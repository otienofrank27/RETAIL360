import type { ProductRecord, SaleRecord } from '../../../shared/types.ts';

export type BackOfficeNavKey =
  | 'dashboard'
  | 'pos'
  | 'products'
  | 'categories'
  | 'inventory'
  | 'customers'
  | 'suppliers'
  | 'purchases'
  | 'transactions'
  | 'refunds'
  | 'reports'
  | 'employees'
  | 'branches'
  | 'hardware'
  | 'settings';

export type SettingsTabKey =
  | 'profile'
  | 'terminals'
  | 'tax'
  | 'receipts'
  | 'integrations'
  | 'audit'
  | 'roles';

export function toTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  return 0;
}

export function buildSaleTextReceipt(
  tenantName: string,
  currency: string,
  kraPin: string | undefined,
  sale: SaleRecord,
  branchName?: string,
): string {
  const lines = [
    tenantName.toUpperCase(),
    ...(branchName ? [`Branch: ${branchName}`] : []),
    ...(kraPin ? [`KRA PIN: ${kraPin}`] : []),
    `Receipt: ${sale.receiptNo}`,
    `Cashier: ${sale.cashierName}`,
    `Payment: ${sale.paymentMethod.replace('_', ' ').toUpperCase()}`,
    `Status: ${sale.paymentStatus}`,
    '--------------------------------',
    ...sale.items.map(
      (i) =>
        `${i.quantity}x ${i.name} @ ${currency} ${(i.unitPriceCents / 100).toFixed(2)} = ${currency} ${(i.lineTotalCents / 100).toFixed(2)}`,
    ),
    '--------------------------------',
    `Subtotal: ${currency} ${(sale.subtotalCents / 100).toFixed(2)}`,
    `Discount: -${currency} ${(sale.discountCents / 100).toFixed(2)}`,
    `VAT:      ${currency} ${(sale.taxCents / 100).toFixed(2)}`,
    `TOTAL:    ${currency} ${(sale.totalCents / 100).toFixed(2)}`,
  ];
  return lines.join('\n');
}

export function computeStockTotals(products: ProductRecord[]) {
  const active = products.filter((p) => p.active !== false);
  let costValueCents = 0;
  let retailValueCents = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  for (const p of active) {
    const qty = Math.max(0, p.stockQty);
    costValueCents += qty * p.costPriceCents;
    retailValueCents += qty * p.unitPriceCents;
    if (p.stockQty <= 0) outOfStockCount += 1;
    else if (p.stockQty <= p.lowStockThreshold) lowStockCount += 1;
  }
  return {
    activeCount: active.length,
    costValueCents,
    retailValueCents,
    lowStockCount,
    outOfStockCount,
  };
}
