import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { calculateCartTotals, formatMoney, toMinorUnits } from '../../shared/money.ts';
import {
  canApproveOverride,
  canManagerApproveLimit,
  hasPermission,
  isOverrideExpired,
} from '../../shared/permissions.ts';
import type { ProductRecord } from '../../shared/types.ts';

const sampleProduct: ProductRecord = {
  id: 'prod_1',
  tenantId: 'biz_1',
  branchId: 'br_1',
  sku: 'R360-001',
  name: 'Kabras Sugar 2kg',
  category: 'Staples',
  unitPriceCents: 38000, // KES 380.00
  costPriceCents: 32000,
  taxRatePct: 16,
  unit: 'bag',
  stockQty: 20,
  lowStockThreshold: 5,
  version: 1,
  active: true,
};

test('toMinorUnits and formatMoney handle decimal precision without float drift', () => {
  assert.equal(toMinorUnits('19.99'), 1999);
  assert.equal(toMinorUnits('0.1'), 10);
  assert.equal(toMinorUnits('1234.565'), 123457);
  assert.equal(formatMoney(125050, 'KES'), 'KES 1,250.50');
});

test('calculateCartTotals enforces subtotal - discount + tax === total', () => {
  const result = calculateCartTotals([
    { product: sampleProduct, quantity: 3, discountPct: 10 },
  ]);
  assert.equal(result.subtotalCents, 114000);
  assert.equal(result.discountCents, 11400);
  assert.equal(result.taxCents, 16416);
  assert.equal(
    result.totalCents,
    result.subtotalCents - result.discountCents + result.taxCents,
  );
  assert.equal(result.itemCount, 3);
});

test('RBAC prevents cashiers from viewing cost margins, expenses, or financial reports', () => {
  assert.equal(hasPermission('cashier', 'sales.create'), true);
  assert.equal(hasPermission('cashier', 'products.view_cost'), false);
  assert.equal(hasPermission('cashier', 'reports.financial'), false);
  assert.equal(hasPermission('cashier', 'expenses.manage'), false);
  assert.equal(hasPermission('cashier', 'settings.manage'), false);
  assert.equal(hasPermission('owner', 'reports.financial'), true);
  assert.equal(hasPermission('accountant', 'expenses.manage'), true);
});

test('Manager override limits and expiration are enforced accurately', () => {
  assert.equal(canApproveOverride('cashier'), false);
  assert.equal(canApproveOverride('supervisor'), true);

  const overRefund = canManagerApproveLimit('supervisor', 500000, 10, 'refund', 750000);
  assert.equal(overRefund.allowed, false);

  const withinRefund = canManagerApproveLimit('supervisor', 500000, 10, 'refund', 250000);
  assert.equal(withinRefund.allowed, true);

  const overDisc = canManagerApproveLimit('supervisor', 500000, 10, 'custom_discount', 1000, 20);
  assert.equal(overDisc.allowed, false);

  const pastIso = new Date(Date.now() - 60_000).toISOString();
  const futureIso = new Date(Date.now() + 60_000).toISOString();
  assert.equal(isOverrideExpired(pastIso), true);
  assert.equal(isOverrideExpired(futureIso), false);
});

test('scrypt PIN hashing verifies valid PIN and rejects wrong PIN safely', () => {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync('4829', salt, 32, { N: 16384, r: 8, p: 1 });
  const good = crypto.scryptSync('4829', salt, 32, { N: 16384, r: 8, p: 1 });
  const bad = crypto.scryptSync('9999', salt, 32, { N: 16384, r: 8, p: 1 });
  assert.equal(crypto.timingSafeEqual(hash, good), true);
  assert.equal(crypto.timingSafeEqual(hash, bad), false);
});
