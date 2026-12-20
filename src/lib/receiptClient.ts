import { authenticatedFetch } from './authService.ts';
import {
  buildDefaultTemplateRecord,
  resolveEffectiveTemplate,
} from '../../shared/receiptTemplates.ts';
import type {
  ReceiptDeliveryRecord,
  ReceiptPaperSize,
  ReceiptPrintLogRecord,
  ReceiptTemplateConfig,
  ReceiptTemplatePresetId,
  ReceiptTemplateRecord,
  ReceiptVerificationSummary,
} from '../../shared/receiptTypes.ts';
import { makeSafeId } from '../../shared/validation.ts';

const TPL_CACHE_KEY = 'retail360_receipt_templates_cache_';
const OFFLINE_DELIVERY_KEY = 'retail360_receipt_delivery_queue_';

export interface DigitalChannelStatus {
  email: { configured: boolean; missingKeys: string[] };
  sms: { configured: boolean; missingKeys: string[] };
  whatsapp: { configured: boolean; missingKeys: string[] };
}

export interface QueuedDigitalDelivery {
  id: string;
  tenantId: string;
  branchId?: string;
  saleId: string;
  receiptNo: string;
  channel: 'email' | 'sms' | 'whatsapp';
  recipient: string;
  verificationUrl?: string;
  note?: string;
  returnPolicy?: string;
  thankYouMessage?: string;
  accentColor?: string;
  queuedAtIso: string;
}

export function loadCachedTemplates(tenantId: string): ReceiptTemplateRecord[] {
  try {
    const raw = window.localStorage.getItem(`${TPL_CACHE_KEY}${tenantId}`);
    if (!raw) return [buildDefaultTemplateRecord(tenantId, 'premium_retail')];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : [buildDefaultTemplateRecord(tenantId, 'premium_retail')];
  } catch {
    return [buildDefaultTemplateRecord(tenantId, 'premium_retail')];
  }
}

export function saveCachedTemplates(tenantId: string, templates: ReceiptTemplateRecord[]): void {
  try {
    window.localStorage.setItem(`${TPL_CACHE_KEY}${tenantId}`, JSON.stringify(templates));
  } catch {
  }
}

export function getEffectiveCachedTemplate(tenantId: string, branchId?: string | null): ReceiptTemplateRecord {
  return resolveEffectiveTemplate(loadCachedTemplates(tenantId), tenantId, branchId);
}

export async function fetchReceiptTemplates(tenantId: string): Promise<{
  templates: ReceiptTemplateRecord[];
  canManage: boolean;
  migrationRequired: boolean;
}> {
  try {
    const res = await authenticatedFetch(`/api/db/tenants/${encodeURIComponent(tenantId)}/receipt-templates`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load receipt templates.');
    const templates = Array.isArray(data.templates) && data.templates.length > 0
      ? (data.templates as ReceiptTemplateRecord[])
      : [buildDefaultTemplateRecord(tenantId, 'premium_retail')];
    saveCachedTemplates(tenantId, templates);
    return {
      templates,
      canManage: Boolean(data.canManage),
      migrationRequired: Boolean(data.migrationRequired),
    };
  } catch {
    return {
      templates: loadCachedTemplates(tenantId),
      canManage: false,
      migrationRequired: false,
    };
  }
}

export async function createReceiptTemplate(
  tenantId: string,
  input: {
    name: string;
    branchId?: string | null;
    presetId: ReceiptTemplatePresetId;
    paperSize: ReceiptPaperSize;
    config: Partial<ReceiptTemplateConfig>;
    logoDataUrl?: string | null;
    isDefault?: boolean;
    isPublished?: boolean;
  },
): Promise<ReceiptTemplateRecord> {
  const res = await authenticatedFetch(`/api/db/tenants/${encodeURIComponent(tenantId)}/receipt-templates`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to create receipt template.');
  return data.template as ReceiptTemplateRecord;
}

export async function updateReceiptTemplate(
  tenantId: string,
  templateId: string,
  input: {
    name?: string;
    branchId?: string | null;
    presetId?: ReceiptTemplatePresetId;
    paperSize?: ReceiptPaperSize;
    config?: Partial<ReceiptTemplateConfig>;
    logoDataUrl?: string | null;
    isDefault?: boolean;
    isPublished?: boolean;
  },
): Promise<ReceiptTemplateRecord> {
  const res = await authenticatedFetch(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/receipt-templates/${encodeURIComponent(templateId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to update receipt template.');
  return data.template as ReceiptTemplateRecord;
}

export async function deleteReceiptTemplate(tenantId: string, templateId: string): Promise<void> {
  const res = await authenticatedFetch(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/receipt-templates/${encodeURIComponent(templateId)}`,
    { method: 'DELETE' },
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to delete receipt template.');
}

export async function fetchDigitalReceiptChannels(): Promise<DigitalChannelStatus> {
  try {
    const res = await fetch('/api/receipts/channels');
    if (!res.ok) throw new Error('Unavailable');
    const data = await res.json();
    return data.channels as DigitalChannelStatus;
  } catch {
    return {
      email: { configured: false, missingKeys: ['RESEND_API_KEY', 'RESEND_FROM_EMAIL'] },
      sms: { configured: false, missingKeys: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER'] },
      whatsapp: { configured: false, missingKeys: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'] },
    };
  }
}

export async function requestReceiptVerificationToken(
  tenantId: string,
  input: {
    saleId: string;
    isRefund?: boolean;
    kraInvoiceNo?: string;
    offlineSale?: {
      receiptNo: string;
      branchName?: string;
      businessName?: string;
      currency?: string;
      subtotalCents: number;
      discountCents: number;
      taxCents: number;
      totalCents: number;
      paymentMethod: string;
      paymentStatus: string;
      issuedAtIso?: string;
    };
  },
): Promise<{ token: string; verificationUrl: string; receiptNo: string } | null> {
  try {
    const res = await authenticatedFetch(
      `/api/db/tenants/${encodeURIComponent(tenantId)}/receipts/verification`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function verifyReceiptTokenPublic(token: string): Promise<
  | ({ ok: true } & ReceiptVerificationSummary)
  | { ok: false; error: string }
> {
  try {
    const res = await fetch(`/api/receipts/verify/${encodeURIComponent(token)}`);
    const data = await res.json();
    if (!res.ok || !data.verified) {
      return { ok: false, error: data.error || 'Could not authenticate receipt.' };
    }
    return { ok: true, ...(data as ReceiptVerificationSummary) };
  } catch {
    return { ok: false, error: 'Unable to reach verification service. Check your connection and retry.' };
  }
}

export async function logReceiptPrintAttempt(
  tenantId: string,
  input: {
    branchId: string;
    saleId: string;
    receiptNo: string;
    printJobKey: string;
    isReprint: boolean;
    paperSize: ReceiptPaperSize;
    printerName?: string;
    status: 'queued' | 'sent' | 'failed' | 'reprinted';
    errorMessage?: string;
  },
): Promise<{ recorded: boolean; duplicate: boolean; copyNumber: number; isReprint?: boolean; error?: string }> {
  try {
    const res = await authenticatedFetch(
      `/api/db/tenants/${encodeURIComponent(tenantId)}/receipts/print-log`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      return { recorded: false, duplicate: false, copyNumber: 1, error: data.error || 'Print log failed.' };
    }
    return data;
  } catch {
    return { recorded: false, duplicate: false, copyNumber: 1 };
  }
}

export async function fetchReceiptPrintLogs(
  tenantId: string,
  saleId?: string,
): Promise<ReceiptPrintLogRecord[]> {
  try {
    const qs = saleId ? `?saleId=${encodeURIComponent(saleId)}` : '';
    const res = await authenticatedFetch(`/api/db/tenants/${encodeURIComponent(tenantId)}/receipts/print-logs${qs}`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.logs) ? (data.logs as ReceiptPrintLogRecord[]) : [];
  } catch {
    return [];
  }
}

export async function deliverDigitalReceipt(
  tenantId: string,
  input: {
    branchId?: string;
    saleId: string;
    receiptNo: string;
    channel: 'email' | 'sms' | 'whatsapp' | 'pdf' | 'link';
    recipient: string;
    verificationUrl?: string;
    note?: string;
    returnPolicy?: string;
    thankYouMessage?: string;
    accentColor?: string;
  },
): Promise<{ ok: boolean; status: string; shareUrl?: string; providerRef?: string; error?: string }> {
  try {
    const res = await authenticatedFetch(
      `/api/db/tenants/${encodeURIComponent(tenantId)}/receipts/deliver`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    const data = await res.json();
    return {
      ok: Boolean(data.ok),
      status: String(data.status || (res.ok ? 'sent' : 'failed')),
      shareUrl: data.shareUrl ? String(data.shareUrl) : undefined,
      providerRef: data.providerRef ? String(data.providerRef) : undefined,
      error: data.error ? String(data.error) : undefined,
    };
  } catch {
    return { ok: false, status: 'queued', error: 'Offline — queued for delivery when connection returns.' };
  }
}

export async function fetchReceiptDeliveries(tenantId: string): Promise<ReceiptDeliveryRecord[]> {
  try {
    const res = await authenticatedFetch(`/api/db/tenants/${encodeURIComponent(tenantId)}/receipts/deliveries`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.deliveries) ? (data.deliveries as ReceiptDeliveryRecord[]) : [];
  } catch {
    return [];
  }
}

export function loadQueuedDeliveries(tenantId: string): QueuedDigitalDelivery[] {
  try {
    const raw = window.localStorage.getItem(`${OFFLINE_DELIVERY_KEY}${tenantId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueDigitalDelivery(
  item: Omit<QueuedDigitalDelivery, 'id' | 'queuedAtIso'>,
): QueuedDigitalDelivery[] {
  const current = loadQueuedDeliveries(item.tenantId);
  const full: QueuedDigitalDelivery = {
    ...item,
    id: makeSafeId('qdlv'),
    queuedAtIso: new Date().toISOString(),
  };
  const next = [full, ...current].slice(0, 100);
  try {
    window.localStorage.setItem(`${OFFLINE_DELIVERY_KEY}${item.tenantId}`, JSON.stringify(next));
  } catch {
  }
  return next;
}

export function removeQueuedDelivery(tenantId: string, id: string): QueuedDigitalDelivery[] {
  const next = loadQueuedDeliveries(tenantId).filter((i) => i.id !== id);
  try {
    window.localStorage.setItem(`${OFFLINE_DELIVERY_KEY}${tenantId}`, JSON.stringify(next));
  } catch {
  }
  return next;
}

/**
 * Converts a browser image data URL into a 1-bit packed ESC/POS GS v 0 raster bitmap
 * suitable for thermal receipt printers (max width 384px for 58mm, 512px for 80mm).
 */
export async function convertLogoToEscPosRaster(
  logoDataUrl: string,
  paperWidthMm: 58 | 80,
): Promise<{ widthBytes: number; height: number; data: Uint8Array } | undefined> {
  if (typeof document === 'undefined' || !logoDataUrl) return undefined;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const maxDots = paperWidthMm === 58 ? 224 : 320;
        const scale = Math.min(1, maxDots / Math.max(1, img.width), 120 / Math.max(1, img.height));
        const width = Math.max(8, Math.ceil((img.width * scale) / 8) * 8);
        const height = Math.max(8, Math.min(140, Math.round(img.height * scale)));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(undefined);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const pixels = ctx.getImageData(0, 0, width, height).data;
        const widthBytes = width / 8;
        const out = new Uint8Array(widthBytes * height);

        for (let y = 0; y < height; y += 1) {
          for (let xByte = 0; xByte < widthBytes; xByte += 1) {
            let byte = 0;
            for (let bit = 0; bit < 8; bit += 1) {
              const x = xByte * 8 + bit;
              const idx = (y * width + x) * 4;
              const alpha = pixels[idx + 3] / 255;
              const r = pixels[idx] * alpha + 255 * (1 - alpha);
              const g = pixels[idx + 1] * alpha + 255 * (1 - alpha);
              const b = pixels[idx + 2] * alpha + 255 * (1 - alpha);
              const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
              if (luminance < 165) {
                byte |= 1 << (7 - bit);
              }
            }
            out[y * widthBytes + xByte] = byte;
          }
        }
        resolve({ widthBytes, height, data: out });
      } catch {
        resolve(undefined);
      }
    };
    img.onerror = () => resolve(undefined);
    img.src = logoDataUrl;
  });
}
