import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { z } from 'zod';
import {
  KraInvoiceRequestSchema,
  MpesaStkRequestSchema,
  OfflineEnvelopeRequestSchema,
  PinHashRequestSchema,
  PinVerifyRequestSchema,
  TenantRoleSchema,
} from './shared/validation.ts';
import { hasPermission } from './shared/permissions.ts';
import type { IntegrationStatus } from './shared/types.ts';
import {
  registerSupabaseRoutes,
  requireUser,
  resolveTenantAccess,
  type AuthedRequest,
} from './server/supabaseRoutes.ts';
import { registerHardwareRoutes } from './server/hardwareRoutes.ts';
import { registerCashierRoutes } from './server/cashierRoutes.ts';
import { registerReceiptRoutes } from './server/receiptRoutes.ts';
import { registerPlatformRoutes } from './server/platformRoutes.ts';
import {
  asyncHandler,
  createRateLimiter,
  createServerTotpEnrollment,
  hashSecretScrypt,
  logSecurityEvent,
  signHmacEnvelope,
  verifyHmacEnvelope,
  verifySecretScrypt,
  verifyServerTotpForUser,
} from './server/securityHelpers.ts';
import { getEmailConfigStatus } from './server/email.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const TotpSetupSchema = z.object({
  email: z.string().email().max(200).optional(),
});

const TotpVerifySchema = z.object({
  code: z.string().trim().min(6).max(16),
});

const InviteCreateSchema = z.object({
  tenantId: z.string().min(2).max(128),
  businessName: z.string().trim().min(2).max(120),
  inviterOrg: z.string().trim().min(2).max(120),
  email: z.string().email().max(200),
  role: TenantRoleSchema,
  expiresHours: z.number().int().min(1).max(168).default(48),
});

const InviteInspectSchema = z.object({
  token: z.string().min(20).max(2048),
});

const AuthAuditSchema = z.object({
  event: z.string().trim().min(2).max(80),
  outcome: z.enum(['success', 'failure', 'challenge']),
  portal: z.enum(['platform_admin', 'business_backoffice', 'pos_terminal', 'auth']),
});

function getIntegrationsStatus(): IntegrationStatus[] {
  const mpesaRequired = ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL'];
  const mpesaMissing = mpesaRequired.filter((k) => !process.env[k]?.trim());

  const kraRequired = ['KRA_ETIMS_BASE_URL', 'KRA_ETIMS_TIN', 'KRA_ETIMS_BRANCH_ID', 'KRA_ETIMS_CMC_KEY'];
  const kraMissing = kraRequired.filter((k) => !process.env[k]?.trim());

  const mpesaEnv = process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';

  const resendStatus = getEmailConfigStatus();

  return [
    {
      id: 'resend_email',
      label: 'Resend Transactional Email',
      configured: resendStatus.configured,
      mode: resendStatus.configured ? 'production' : 'unconfigured',
      missingKeys: resendStatus.missingKeys,
      description: 'Verification emails, password resets, staff invitations, and customer POS receipts.',
    },
    {
      id: 'mpesa_daraja',
      label: 'M-Pesa Daraja STK Push',
      configured: mpesaMissing.length === 0,
      mode: mpesaMissing.length === 0 ? mpesaEnv : 'unconfigured',
      missingKeys: mpesaMissing,
      description: 'Safaricom Lipa na M-Pesa Online STK Push with server-side callback verification.',
    },
    {
      id: 'kra_etims',
      label: 'KRA eTIMS Fiscal Tax',
      configured: kraMissing.length === 0,
      mode: kraMissing.length === 0 ? 'sandbox' : 'unconfigured',
      missingKeys: kraMissing,
      description: 'Kenya Revenue Authority eTIMS electronic tax invoice signing and transmission.',
    },
  ];
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '512kb' }));

  const securityLimiter = createRateLimiter(30, 60_000);
  const integrationLimiter = createRateLimiter(20, 60_000);
  const authLimiter = createRateLimiter(20, 60_000);

  registerSupabaseRoutes(app, authLimiter);
  registerCashierRoutes(app);
  registerHardwareRoutes(app);
  registerReceiptRoutes(app);
  registerPlatformRoutes(app);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'retail360-api',
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/security/hash-pin', securityLimiter, requireUser, (req, res) => {
    const parsed = PinHashRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PIN format.' });
      return;
    }
    const { salt, hash } = hashSecretScrypt(parsed.data.pin);
    res.json({ salt, hash, algorithm: 'scrypt-n16384-r8-p1' });
  });

  app.post('/api/security/verify-pin', securityLimiter, requireUser, (req, res) => {
    const parsed = PinVerifyRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification payload.' });
      return;
    }
    const valid = verifySecretScrypt(parsed.data.pin, parsed.data.salt, parsed.data.hash);
    res.json({ valid });
  });

  app.post('/api/security/issue-terminal-credential', securityLimiter, requireUser, (_req, res) => {
    const rawToken = `r360_term_${crypto.randomBytes(24).toString('base64url')}`;
    const digest = crypto.createHash('sha256').update(rawToken).digest('hex');
    res.json({
      provisioningTokenPreview: `${rawToken.slice(0, 14)}…${rawToken.slice(-4)}`,
      credentialHash: digest,
      issuedAtIso: new Date().toISOString(),
    });
  });

  app.post(
    '/api/security/offline-envelope',
    securityLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res) => {
      const parsed = OfflineEnvelopeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid offline envelope request.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const { data: staffRow, error: staffErr } = await req.userClient!
        .from('staff')
        .select('id, role, active, branch_id')
        .eq('tenant_id', parsed.data.tenantId)
        .eq('id', parsed.data.staffId)
        .maybeSingle();

      if (staffErr || !staffRow || !staffRow.active) {
        res.status(403).json({ error: 'Active employee profile is required to issue an offline token.' });
        return;
      }

      const now = Date.now();
      const expiresAt = now + parsed.data.ttlHours * 3600_000;
      const payload = {
        tenantId: parsed.data.tenantId,
        branchId: String(staffRow.branch_id || parsed.data.branchId),
        terminalId: parsed.data.terminalId,
        staffId: String(staffRow.id),
        role: String(staffRow.role),
        issuedAtIso: new Date(now).toISOString(),
        expiresAtIso: new Date(expiresAt).toISOString(),
      };
      const envelope = signHmacEnvelope(payload);

      logSecurityEvent({
        event: 'offline_envelope_issued',
        outcome: 'success',
        actor: req.authUser?.id,
        tenantId: parsed.data.tenantId,
        detail: `staff=${String(staffRow.id)}`,
      });

      res.json({
        envelope,
        expiresAtIso: payload.expiresAtIso,
        algorithm: 'HMAC-SHA256',
      });
    }),
  );

  app.post('/api/auth/2fa/setup', securityLimiter, requireUser, (req: AuthedRequest, res) => {
    const parsed = TotpSetupSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid email address for authenticator setup.' });
      return;
    }
    const email = req.authUser!.email || parsed.data.email || 'admin@retail360.local';
    const enrollment = createServerTotpEnrollment(req.authUser!.id, email);
    logSecurityEvent({
      event: 'totp_enrollment_created',
      outcome: 'success',
      actor: req.authUser!.id,
    });
    res.json({
      secretBase32: enrollment.secretBase32,
      otpauthUri: enrollment.otpauthUri,
      backupCodes: enrollment.backupCodes,
    });
  });

  app.post('/api/auth/2fa/verify', securityLimiter, requireUser, (req: AuthedRequest, res) => {
    const parsed = TotpVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid 6-digit authenticator code or recovery code.' });
      return;
    }
    const result = verifyServerTotpForUser(req.authUser!.id, parsed.data.code);
    if (result.verified) {
      logSecurityEvent({
        event: 'totp_verified',
        outcome: 'success',
        actor: req.authUser!.id,
        detail: `method=${result.method}`,
      });
      res.json({ verified: true, method: result.method });
      return;
    }
    if (result.reason === 'not_enrolled') {
      res.status(400).json({
        verified: false,
        error: 'Two-factor authentication has not been initialized for this session.',
      });
      return;
    }
    if (result.reason === 'locked') {
      logSecurityEvent({
        event: 'totp_lockout_triggered',
        outcome: 'alert',
        actor: req.authUser!.id,
      });
      res.status(429).json({
        verified: false,
        error: `Too many failed 2FA attempts. Retry in ${result.retryAfterSeconds ?? 300}s.`,
      });
      return;
    }
    logSecurityEvent({
      event: 'totp_verify_failed',
      outcome: 'failure',
      actor: req.authUser!.id,
    });
    res.status(401).json({ verified: false, error: 'Verification code is invalid or expired.' });
  });

  app.post(
    '/api/auth/invite/create',
    securityLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res) => {
      const parsed = InviteCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation payload.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'employees.manage')) {
        res.status(403).json({ error: 'Only owners, admins, or branch managers can invite employees.' });
        return;
      }
      if (parsed.data.role === 'owner' && access.role !== 'owner') {
        res.status(403).json({ error: 'Only a business owner can issue an owner invitation.' });
        return;
      }

      const now = Date.now();
      const expiresAtIso = new Date(now + parsed.data.expiresHours * 3600_000).toISOString();
      const payload = {
        ...parsed.data,
        nonce: crypto.randomBytes(8).toString('hex'),
        issuedAtIso: new Date(now).toISOString(),
        expiresAtIso,
      };
      const token = signHmacEnvelope(payload);
      logSecurityEvent({
        event: 'staff_invite_created',
        outcome: 'success',
        actor: req.authUser!.id,
        tenantId: parsed.data.tenantId,
        detail: `role=${parsed.data.role}`,
      });
      res.json({ token, expiresAtIso });
    }),
  );

  app.post('/api/auth/invite/inspect', securityLimiter, (req, res) => {
    const parsed = InviteInspectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ valid: false, reason: 'invalid_token', error: 'Malformed invitation token.' });
      return;
    }
    const verified = verifyHmacEnvelope<{
      tenantId: string;
      businessName: string;
      inviterOrg: string;
      email: string;
      role: string;
      expiresAtIso: string;
    }>(parsed.data.token);
    if (!verified.valid) {
      if (verified.reason === 'expired_token') {
        res.status(410).json({ valid: false, reason: 'expired_invitation', error: 'This staff invitation has expired.' });
        return;
      }
      res.status(401).json({ valid: false, reason: 'invalid_token', error: 'Invitation token signature could not be verified.' });
      return;
    }
    const payload = verified.payload;
    res.json({
      valid: true,
      invitation: {
        tenantId: payload.tenantId,
        businessName: payload.businessName,
        inviterOrg: payload.inviterOrg,
        email: payload.email,
        role: payload.role,
        expiresAtIso: payload.expiresAtIso,
      },
    });
  });

  app.post('/api/auth/event-log', securityLimiter, (req, res) => {
    const parsed = AuthAuditSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid audit event.' });
      return;
    }
    logSecurityEvent({
      event: `auth_${parsed.data.event}`,
      outcome: parsed.data.outcome === 'challenge' ? 'alert' : parsed.data.outcome,
      detail: `portal=${parsed.data.portal}`,
    });
    res.json({ recorded: true });
  });

  app.get('/api/integrations/status', (_req, res) => {
    res.json({ integrations: getIntegrationsStatus() });
  });

  app.post(
    '/api/integrations/mpesa/stk-push',
    integrationLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res) => {
      const parsed = MpesaStkRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid M-Pesa STK request.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'sales.create')) {
        res.status(403).json({ error: 'Your role is not permitted to initiate M-Pesa charges.' });
        return;
      }
      const status = getIntegrationsStatus().find((i) => i.id === 'mpesa_daraja')!;
      if (!status.configured) {
        res.status(503).json({
          error: 'M-Pesa Daraja credentials are not configured on the server.',
          code: 'INTEGRATION_CREDENTIALS_REQUIRED',
          missingKeys: status.missingKeys,
          paymentStatus: 'pending_verification',
        });
        return;
      }
      res.status(501).json({
        error: 'Live Daraja callback tunnel verification must be enabled for your production hostname before initiating charges.',
        code: 'CALLBACK_VERIFICATION_REQUIRED',
        paymentStatus: 'pending_verification',
      });
    }),
  );

  app.post(
    '/api/integrations/kra-etims/submit',
    integrationLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res) => {
      const parsed = KraInvoiceRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid KRA eTIMS invoice payload.' });
        return;
      }
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, parsed.data.tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'sales.create')) {
        res.status(403).json({ error: 'Your role is not permitted to submit fiscal invoices.' });
        return;
      }
      const status = getIntegrationsStatus().find((i) => i.id === 'kra_etims')!;
      if (!status.configured) {
        res.status(503).json({
          error: 'KRA eTIMS OSCU/VSCU credentials are not configured on the server.',
          code: 'INTEGRATION_CREDENTIALS_REQUIRED',
          missingKeys: status.missingKeys,
          submissionStatus: 'not_submitted',
        });
        return;
      }
      res.status(501).json({
        error: 'Configure signed KRA VSCU/OSCU transport certificate to transmit live fiscal invoices.',
        code: 'FISCAL_TRANSPORT_REQUIRED',
        submissionStatus: 'not_submitted',
      });
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);
  let vite: ViteDevServer | null = null;

  if (!isProduction) {
    const wsOption = process.env.DISABLE_HMR === 'true' ? false : { server: httpServer };
    vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: wsOption,
        ws: wsOption,
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexPath = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err instanceof Error ? err.message : 'Unknown error');
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Retail360 server listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = (signal: string) => {
    console.info(`Received ${signal}, shutting down Retail360 server...`);
    const finish = () => {
      httpServer.close(() => {
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 3000).unref();
    };
    if (vite) {
      void vite.close().finally(finish);
    } else {
      finish();
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason instanceof Error ? reason.message : reason);
});

startServer().catch((err) => {
  console.error('Failed to start Retail360 server:', err);
  process.exit(1);
});
