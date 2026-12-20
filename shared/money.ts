import Decimal from 'decimal.js';
import type { CartItem, SaleLineItem } from './types.ts';

Decimal.set({ rounding: Decimal.ROUND_HALF_UP });

export function toMinorUnits(amount: string | number): number {
  const dec = new Decimal(amount || 0);
  if (!dec.isFinite()) throw new Error('Invalid monetary amount.');
  return dec.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

export function formatMoney(cents: number, currency = 'KES'): string {
  const dec = new Decimal(cents || 0).dividedBy(100);
  const formatted = dec.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${currency} ${formatted}`;
}

export function calculateCartTotals(items: CartItem[]): {
  lineItems: SaleLineItem[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  itemCount: number;
} {
  let subtotalCents = 0;
  let discountCents = 0;
  let taxCents = 0;
  let itemCount = 0;

  const lineItems: SaleLineItem[] = items.map((item) => {
    const qty = Math.max(0, Math.floor(item.quantity));
    const unitPrice = item.overrideUnitPriceCents ?? item.product.unitPriceCents;
    const lineSub = new Decimal(unitPrice).times(qty).toDecimalPlaces(0).toNumber();
    const clampedPct = Math.min(100, Math.max(0, item.discountPct));
    const lineDisc = new Decimal(lineSub).times(clampedPct).dividedBy(100).toDecimalPlaces(0).toNumber();
    const taxable = Math.max(0, lineSub - lineDisc);
    const lineTax = new Decimal(taxable).times(item.product.taxRatePct).dividedBy(100).toDecimalPlaces(0).toNumber();
    const lineTotal = taxable + lineTax;

    subtotalCents += lineSub;
    discountCents += lineDisc;
    taxCents += lineTax;
    itemCount += qty;

    return {
      productId: item.product.id,
      sku: item.product.sku,
      name: item.product.name,
      quantity: qty,
      unitPriceCents: unitPrice,
      discountCents: lineDisc,
      taxRatePct: item.product.taxRatePct,
      lineTotalCents: lineTotal,
    };
  });

  const totalCents = subtotalCents - discountCents + taxCents;
  return { lineItems, subtotalCents, discountCents, taxCents, totalCents, itemCount };
}

export function calculateGrossMarginPct(revenueCents: number, costCents: number): number {
  if (revenueCents <= 0) return 0;
  return new Decimal(revenueCents).minus(costCents).dividedBy(revenueCents).times(100).toDecimalPlaces(1).toNumber();
}
