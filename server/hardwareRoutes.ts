import net from 'node:net';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  encodeCashDrawerPulse,
  ESCPOS_COMMANDS,
  parseEscPosPaperStatus,
} from '../shared/escpos.ts';
import { hasPermission, isOverrideExpired } from '../shared/permissions.ts';
import { makeSafeId, SafeIdSchema } from '../shared/validation.ts';
import {
  asyncHandler,
  createRateLimiter,
  logSecurityEvent,
} from './securityHelpers.ts';
import {
  requireUser,
  resolveTenantAccess,
  type AuthedRequest,
} from './supabaseRoutes.ts';

const ALLOWED_PRINTER_PORTS = new Set([9100, 9101, 9102, 9103, 9104, 9105, 4000, 515, 631]);
const MAX_PAYLOAD_BYTES = 128 * 1024;
const SOCKET_TIMEOUT_MS = 3000;

/**
 * Allows only RFC1918 private LAN IPv4 addresses for direct TCP printer sockets.
 * Strictly blocks loopback (127.x), link-local/metadata (169.254.x), multicast,
 * broadcast, and public internet addresses to prevent SSRF.
 */
export function isAllowedLanPrinterHost(host: string): boolean {
  const trimmed = host.trim();
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function isAllowedPrinterPort(port: number): boolean {
  return Number.isInteger(port) && ALLOWED_PRINTER_PORTS.has(port);
}

const LanPrinterTargetSchema = z.object({
  tenantId: SafeIdSchema,
  host: z.string().trim().min(7).max(45).refine(
    isAllowedLanPrinterHost,
    'Enter a private LAN IPv4 address (10.x.x.x, 172.16-31.x.x, or 192.168.x.x).',
  ),
  port: z.number().int().refine(
    isAllowedPrinterPort,
    'Use a supported raw printing port (9100-9105, 4000, 515, or 631).',
  ).default(9100),
});

const NetworkPrintSchema = LanPrinterTargetSchema.extend({
  jobId: z.string().trim().min(4).max(96),
  deviceLabel: z.string().trim().min(1).max(80).default('LAN Printer'),
  kind: z.enum(['receipt', 'refund_receipt', 'test_page', 'label', 'pole_display']).default('receipt'),
  payloadBase64: z.string().min(4).max(Math.ceil((MAX_PAYLOAD_BYTES * 4) / 3) + 16),
  receiptNo: z.string().trim().max(64).optional(),
});

const DrawerPulseSchema = LanPrinterTargetSchema.extend({
  pin: z.union([z.literal(2), z.literal(5)]).default(2),
  reason: z.enum(['cash_sale', 'manual_authorized']),
  saleId: SafeIdSchema.optional(),
  overrideId: SafeIdSchema.optional(),
  deviceLabel: z.string().trim().min(1).max(80).default('Cash Drawer'),
});

const completedJobIds = new Map<string, number>();

function rememberPrintJob(key: string): void {
  const now = Date.now();
  completedJobIds.set(key, now);
  if (completedJobIds.size > 5000) {
    for (const [k, ts] of completedJobIds.entries()) {
      if (now - ts > 60 * 60_000) completedJobIds.delete(k);
    }
  }
}

function hasRecentPrintJob(key: string): boolean {
  const ts = completedJobIds.get(key);
  if (!ts) return false;
  if (Date.now() - ts > 60 * 60_000) {
    completedJobIds.delete(key);
    return false;
  }
  return true;
}

function formatSocketError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  switch (code) {
    case 'ECONNREFUSED':
      return 'Connection refused by printer. Confirm the printer is powered on and raw TCP port 9100 is enabled.';
    case 'ETIMEDOUT':
      return 'Timed out waiting for the printer. Check LAN/Wi-Fi connectivity and that this server is on the same store network.';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'Printer IP is unreachable from this server. Cloud-hosted servers cannot reach private store LAN printers without an on-site bridge; use WebUSB, Web Serial, or Web Bluetooth directly in the browser.';
    default:
      return err instanceof Error ? err.message : 'Network socket error while communicating with printer.';
  }
}

function sendTcpBytes(
  host: string,
  port: number,
  payload: Uint8Array,
  options?: { queryPaperStatus?: boolean; timeoutMs?: number },
): Promise<{ latencyMs: number; bytesWritten: number; paperStatus: 'ready' | 'paper_near_end' | 'paper_out' | 'unknown' }> {
  const timeoutMs = options?.timeoutMs ?? SOCKET_TIMEOUT_MS;
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    let statusChunk: number | null = null;

    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    const finishOk = (bytesWritten: number) => {
      if (settled) return;
      settled = true;
      const paperStatus =
        statusChunk !== null ? parseEscPosPaperStatus(statusChunk) : 'unknown';
      socket.end();
      socket.destroy();
      resolve({
        latencyMs: Date.now() - startedAt,
        bytesWritten,
        paperStatus,
      });
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => {
      const err = new Error('Socket timeout') as Error & { code?: string };
      err.code = 'ETIMEDOUT';
      finishErr(err);
    });
    socket.on('error', finishErr);

    socket.on('data', (chunk) => {
      if (chunk.length > 0 && statusChunk === null) {
        statusChunk = chunk[0];
        if (options?.queryPaperStatus) {
          finishOk(payload.length);
        }
      }
    });

    socket.connect(port, host, () => {
      if (payload.length === 0) {
        finishOk(0);
        return;
      }
      socket.write(Buffer.from(payload), (writeErr) => {
        if (writeErr) {
          finishErr(writeErr);
          return;
        }
        if (options?.queryPaperStatus) {
          // Wait briefly for DLE EOT 4 byte; printers that don't reply still succeed with 'unknown'
          setTimeout(() => finishOk(payload.length), 350).unref();
        } else {
          setTimeout(() => finishOk(payload.length), 120).unref();
        }
      });
    });
  });
}

export function registerHardwareRoutes(app: Express): void {
  const hwLimiter = createRateLimiter(40, 60_000);

  app.get('/api/hardware/capabilities', (_req: Request, res: Response) => {
    res.json({
      networkTcpBridge: true,
      allowedPorts: Array.from(ALLOWED_PRINTER_PORTS).sort((a, b) => a - b),
      privateLanOnly: true,
      maxPayloadBytes: MAX_PAYLOAD_BYTES,
      deploymentNote:
        'LAN TCP (port 9100) printing works directly when the Retail360 server runs on the same local network as the printer. For cloud deployments, connect thermal/label printers via WebUSB, Web Serial, or Web Bluetooth in Chrome/Edge.',
    });
  });

  app.post(
    '/api/hardware/network-probe',
    hwLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const parsed = LanPrinterTargetSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid printer target.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ ok: false, error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'sales.create') && !hasPermission(access.role, 'terminals.manage')) {
        res.status(403).json({ ok: false, error: 'You do not have permission to probe store hardware.' });
        return;
      }

      try {
        const result = await sendTcpBytes(
          parsed.data.host,
          parsed.data.port,
          ESCPOS_COMMANDS.QUERY_PAPER_STATUS,
          { queryPaperStatus: true, timeoutMs: 2500 },
        );
        res.json({
          ok: true,
          reachable: true,
          host: parsed.data.host,
          port: parsed.data.port,
          latencyMs: result.latencyMs,
          paperStatus: result.paperStatus,
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          reachable: false,
          host: parsed.data.host,
          port: parsed.data.port,
          error: formatSocketError(err),
        });
      }
    }),
  );

  app.post(
    '/api/hardware/network-print',
    hwLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const parsed = NetworkPrintSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid print job payload.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ ok: false, error: access.error });
        return;
      }
      const requiredPerm =
        parsed.data.kind === 'test_page' || parsed.data.kind === 'label'
          ? hasPermission(access.role, 'terminals.manage') || hasPermission(access.role, 'products.manage') || hasPermission(access.role, 'sales.create')
          : hasPermission(access.role, 'sales.create');
      if (!requiredPerm) {
        res.status(403).json({ ok: false, error: 'You do not have permission to send print jobs.' });
        return;
      }

      const dedupeKey = `${parsed.data.tenantId}:${parsed.data.jobId}`;
      if (hasRecentPrintJob(dedupeKey)) {
        res.json({ ok: true, deduplicated: true, jobId: parsed.data.jobId });
        return;
      }

      let rawBytes: Buffer;
      try {
        rawBytes = Buffer.from(parsed.data.payloadBase64, 'base64');
      } catch {
        res.status(400).json({ ok: false, error: 'Print payload is not valid base64.' });
        return;
      }
      if (rawBytes.length === 0 || rawBytes.length > MAX_PAYLOAD_BYTES) {
        res.status(400).json({ ok: false, error: `Print payload must be between 1 and ${MAX_PAYLOAD_BYTES} bytes.` });
        return;
      }

      try {
        const result = await sendTcpBytes(
          parsed.data.host,
          parsed.data.port,
          new Uint8Array(rawBytes),
          { timeoutMs: SOCKET_TIMEOUT_MS },
        );
        rememberPrintJob(dedupeKey);
        logSecurityEvent({
          event: 'network_print_sent',
          outcome: 'success',
          actor: req.authUser!.id,
          tenantId: parsed.data.tenantId,
          detail: `kind=${parsed.data.kind} host=${parsed.data.host}:${parsed.data.port} bytes=${result.bytesWritten}`,
        });
        res.json({
          ok: true,
          jobId: parsed.data.jobId,
          bytesWritten: result.bytesWritten,
          latencyMs: result.latencyMs,
          paperStatus: result.paperStatus,
        });
      } catch (err) {
        logSecurityEvent({
          event: 'network_print_failed',
          outcome: 'failure',
          actor: req.authUser!.id,
          tenantId: parsed.data.tenantId,
          detail: `kind=${parsed.data.kind} host=${parsed.data.host}:${parsed.data.port}`,
        });
        res.status(502).json({
          ok: false,
          jobId: parsed.data.jobId,
          error: formatSocketError(err),
        });
      }
    }),
  );

  app.post(
    '/api/hardware/drawer-pulse',
    hwLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const parsed = DrawerPulseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid cash drawer command.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ ok: false, error: access.error });
        return;
      }
      const db = req.userClient!;

      if (parsed.data.reason === 'cash_sale') {
        if (!hasPermission(access.role, 'sales.create') || !parsed.data.saleId) {
          res.status(403).json({ ok: false, error: 'Authorized cash sale reference required to open cash drawer.' });
          return;
        }
        const { data: saleRow } = await db
          .from('sales')
          .select('id, payment_method')
          .eq('tenant_id', parsed.data.tenantId)
          .eq('id', parsed.data.saleId)
          .maybeSingle();
        if (!saleRow || !['cash', 'split'].includes(String(saleRow.payment_method))) {
          res.status(403).json({ ok: false, error: 'Drawer open requires a verified cash or split sale.' });
          return;
        }
      } else {
        if (!parsed.data.overrideId) {
          res.status(403).json({ ok: false, error: 'Manager override approval is required to open the cash drawer manually.' });
          return;
        }
        const { data: ovr } = await db
          .from('manager_overrides')
          .select('id, action_type, decision, used, expires_at_iso')
          .eq('tenant_id', parsed.data.tenantId)
          .eq('id', parsed.data.overrideId)
          .maybeSingle();
        if (
          !ovr ||
          ovr.action_type !== 'drawer_open' ||
          ovr.decision !== 'approved' ||
          ovr.used ||
          isOverrideExpired(String(ovr.expires_at_iso))
        ) {
          res.status(403).json({ ok: false, error: 'Drawer override approval is invalid, expired, or already used.' });
          return;
        }
        await db.from('manager_overrides').update({ used: true }).eq('id', ovr.id).eq('tenant_id', parsed.data.tenantId);
      }

      const pulseBytes = encodeCashDrawerPulse(parsed.data.pin);
      try {
        const result = await sendTcpBytes(parsed.data.host, parsed.data.port, pulseBytes, {
          timeoutMs: 2500,
        });
        await db.from('audit_logs').insert({
          id: makeSafeId('aud'),
          tenant_id: parsed.data.tenantId,
          actor_uid: req.authUser!.id,
          actor_email: req.authUser!.email || '',
          actor_role: access.role,
          action: 'CASH_DRAWER_PULSE_SENT',
          resource_type: 'hardware_device',
          resource_id: `${parsed.data.host}:${parsed.data.port}`,
          summary: `Sent RJ11 pin ${parsed.data.pin} open pulse to ${parsed.data.deviceLabel} (${parsed.data.reason}).`,
          severity: parsed.data.reason === 'manual_authorized' ? 'warning' : 'info',
        });
        res.json({
          ok: true,
          latencyMs: result.latencyMs,
          hardwareAck: false,
          note: 'ESC/POS pulse transmitted over TCP. Most RJ11 drawers do not send a physical latch confirmation back to the printer.',
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          error: formatSocketError(err),
        });
      }
    }),
  );
}
