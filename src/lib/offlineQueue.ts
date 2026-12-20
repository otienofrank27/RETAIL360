import type { SaleLineItem, PaymentMethod, PaymentStatus } from '../../shared/types.ts';

export interface QueuedOfflineSale {
  id: string;
  tenantId: string;
  receiptNo: string;
  branchId: string;
  terminalId: string;
  cashierStaffId: string;
  cashierName: string;
  customerId?: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  cashTenderedCents: number;
  changeDueCents: number;
  overrideId?: string;
  idempotencyKey: string;
  items: SaleLineItem[];
  itemCount: number;
  queuedAtIso: string;
  integrityTag?: string;
}

const STORAGE_KEY_PREFIX = 'retail360_outbox_';

/**
 * Computes a deterministic client-side integrity checksum (FNV-1a 64-bit split)
 * to detect accidental corruption or casual localStorage tampering before sync.
 * Note: This is NOT a substitute for server-side validation — the backend always
 * re-validates prices, stock, permissions, and idempotency keys on sync.
 */
export function computeQueueIntegrityTag(sale: QueuedOfflineSale): string {
  const canonical = JSON.stringify({
    id: sale.id,
    tenantId: sale.tenantId,
    receiptNo: sale.receiptNo,
    branchId: sale.branchId,
    terminalId: sale.terminalId,
    cashierStaffId: sale.cashierStaffId,
    subtotalCents: sale.subtotalCents,
    discountCents: sale.discountCents,
    taxCents: sale.taxCents,
    totalCents: sale.totalCents,
    paymentMethod: sale.paymentMethod,
    cashTenderedCents: sale.cashTenderedCents,
    changeDueCents: sale.changeDueCents,
    idempotencyKey: sale.idempotencyKey,
    items: sale.items.map((i) => [i.productId, i.quantity, i.unitPriceCents, i.discountCents, i.lineTotalCents]),
    itemCount: sale.itemCount,
    queuedAtIso: sale.queuedAtIso,
  });
  let h1 = 0xdeadbeef ^ canonical.length;
  let h2 = 0x41c6ce57 ^ canonical.length;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function isOfflineSaleIntact(sale: QueuedOfflineSale): boolean {
  if (!sale || typeof sale !== 'object') return false;
  if (!sale.integrityTag) return true;
  return sale.integrityTag === computeQueueIntegrityTag(sale);
}

export function getQueuedSales(tenantId: string): QueuedOfflineSale[] {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${tenantId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is QueuedOfflineSale => isOfflineSaleIntact(item as QueuedOfflineSale));
  } catch {
    return [];
  }
}

export function enqueueOfflineSale(sale: QueuedOfflineSale): QueuedOfflineSale[] {
  const existing = getQueuedSales(sale.tenantId);
  if (existing.some((item) => item.idempotencyKey === sale.idempotencyKey)) {
    return existing;
  }
  const tagged: QueuedOfflineSale = {
    ...sale,
    integrityTag: computeQueueIntegrityTag(sale),
  };
  const updated = [tagged, ...existing].slice(0, 200);
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${sale.tenantId}`, JSON.stringify(updated));
  } catch {
  }
  return updated;
}

export function removeQueuedSale(tenantId: string, idempotencyKey: string): QueuedOfflineSale[] {
  const updated = getQueuedSales(tenantId).filter((s) => s.idempotencyKey !== idempotencyKey);
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${tenantId}`, JSON.stringify(updated));
  } catch {
  }
  return updated;
}
