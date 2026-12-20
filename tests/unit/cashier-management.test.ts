import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeShiftTotals,
  generateTemporaryPassword,
  hashInviteToken,
  scopeWorkspaceForRole,
} from '../../server/cashierRoutes.ts';
import {
  canManageRoleAssignment,
  effectivePermissions,
} from '../../shared/permissions.ts';
import { StrongPasswordSchema } from '../../shared/validation.ts';

test('hashInviteToken produces deterministic SHA-256 hex digest without raw token leakage', () => {
  const raw = 'inv_secret_token_example_123456';
  const h1 = hashInviteToken(raw);
  const h2 = hashInviteToken(raw);
  assert.equal(h1, h2);
  assert.match(h1, /^[a-f0-9]{64}$/);
  assert.notEqual(h1, raw);
  assert.notEqual(h1, hashInviteToken(raw + 'x'));
});

test('generateTemporaryPassword satisfies StrongPasswordSchema and generates unique passwords', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 20; i += 1) {
    const pw = generateTemporaryPassword();
    assert.ok(pw.length >= 12);
    const check = StrongPasswordSchema.safeParse(pw);
    assert.equal(check.success, true, `Generated password failed policy: ${pw}`);
    assert.equal(seen.has(pw), false);
    seen.add(pw);
  }
});

test('computeShiftTotals accurately separates cash, digital, split, credit, refunds, expected cash, and variance', () => {
  const result = computeShiftTotals(
    [
      { paymentMethod: 'cash', totalCents: 150000, cashTenderedCents: 200000, changeDueCents: 50000, paymentStatus: 'paid_cash' },
      { paymentMethod: 'mpesa_stk', totalCents: 80000, paymentStatus: 'paid_mpesa' },
      { paymentMethod: 'card', totalCents: 120000, paymentStatus: 'paid_card' },
      { paymentMethod: 'split', totalCents: 100000, cashTenderedCents: 40000, changeDueCents: 0, paymentStatus: 'pending_verification' },
      { paymentMethod: 'credit', totalCents: 50000, paymentStatus: 'credit_posted' },
      { paymentMethod: 'cash', totalCents: 999999, paymentStatus: 'failed' },
    ],
    [{ amountCents: 25000 }],
    500000, // opening float 5,000.00
    660000, // actual counted 6,600.00
  );

  assert.equal(result.transactionCount, 5);
  assert.equal(result.totalCashSalesCents, 190000); // 150000 cash + 40000 split cash leg
  assert.equal(result.totalDigitalSalesCents, 260000); // 80000 mpesa + 120000 card + 60000 split digital leg
  assert.equal(result.totalCreditSalesCents, 50000);
  assert.equal(result.totalRefundsCents, 25000);
  assert.equal(result.expectedCashCents, 665000); // 500000 + 190000 - 25000
  assert.equal(result.varianceCents, -5000); // short 50.00
});

test('scopeWorkspaceForRole isolates cashiers to own sales/shifts/refunds, assigned branch products with zeroed cost, and masks customer PII', () => {
  const sample = {
    branches: [
      { id: 'br_1', name: 'Main' },
      { id: 'br_2', name: 'Westlands' },
    ],
    staff: [
      { id: 'st_cash1', userId: 'u_cash1', branchId: 'br_1', email: 'c1@shop.test', phone: '+254700111111' },
      { id: 'st_cash2', userId: 'u_cash2', branchId: 'br_1', email: 'c2@shop.test', phone: '+254700222222' },
    ],
    products: [
      { branchId: 'br_1', costPriceCents: 4500 },
      { branchId: 'br_2', costPriceCents: 9900 },
    ],
    sales: [
      { branchId: 'br_1', cashierStaffId: 'st_cash1', createdBy: 'u_cash1' },
      { branchId: 'br_1', cashierStaffId: 'st_cash2', createdBy: 'u_cash2' },
      { branchId: 'br_2', cashierStaffId: 'st_cash1', createdBy: 'u_cash1' },
    ],
    refunds: [
      { branchId: 'br_1', requestedByStaffId: 'st_cash1', createdBy: 'u_cash1' },
      { branchId: 'br_1', requestedByStaffId: 'st_cash2', createdBy: 'u_cash2' },
    ],
    shifts: [
      { branchId: 'br_1', staffId: 'st_cash1' },
      { branchId: 'br_1', staffId: 'st_cash2' },
    ],
    overrides: [
      { branchId: 'br_1', requestedByStaffId: 'st_cash1', createdBy: 'u_cash1' },
      { branchId: 'br_1', requestedByStaffId: 'st_cash2', createdBy: 'u_cash2' },
    ],
    customers: [
      { branchId: 'br_1', email: 'vip@cust.test', phone: '+254711999999' },
      { branchId: 'br_2', email: 'other@cust.test', phone: '+254722888888' },
    ],
    stockMovements: [
      { branchId: 'br_1', unitCostCents: 3000 },
      { branchId: 'br_2', unitCostCents: 4000 },
    ],
  };

  const cashierView = scopeWorkspaceForRole(sample, {
    role: 'cashier',
    userId: 'u_cash1',
    branchIds: ['br_1'],
    canViewCosts: false,
  });

  assert.equal(cashierView.branches.length, 1);
  assert.equal(cashierView.staff.length, 1);
  assert.equal(cashierView.staff[0].id, 'st_cash1');
  assert.equal(cashierView.products.length, 1);
  assert.equal(cashierView.products[0].costPriceCents, 0);
  assert.equal(cashierView.sales.length, 1);
  assert.equal(cashierView.sales[0].cashierStaffId, 'st_cash1');
  assert.equal(cashierView.refunds.length, 1);
  assert.equal(cashierView.shifts.length, 1);
  assert.equal(cashierView.overrides.length, 1);
  assert.equal(cashierView.stockMovements.length, 0);
  assert.equal(cashierView.customers.length, 1);
  assert.equal(cashierView.customers[0].email, undefined);
  assert.equal(cashierView.customers[0].phone, undefined);

  const managerView = scopeWorkspaceForRole(sample, {
    role: 'branch_manager',
    userId: 'u_mgr',
    branchIds: ['br_1'],
    canViewCosts: true,
  });
  assert.equal(managerView.sales.length, 2);
  assert.equal(managerView.products.length, 1);
  assert.equal(managerView.products[0].costPriceCents, 4500);

  const ownerView = scopeWorkspaceForRole(sample, {
    role: 'owner',
    userId: 'u_owner',
    branchIds: [],
    canViewCosts: true,
  });
  assert.equal(ownerView.branches.length, 2);
  assert.equal(ownerView.sales.length, 3);
  assert.equal(ownerView.products.length, 2);
});

test('effectivePermissions prevents privilege escalation for cashiers via customPermissions', () => {
  const perms = effectivePermissions('cashier', [
    'employees.manage',
    'branches.manage',
    'settings.manage',
    'tax.configure',
    'terminals.manage',
    'payments.manage',
    'sales.reprint',
    'customers.manage',
  ]);

  assert.equal(perms.includes('sales.reprint'), true);
  assert.equal(perms.includes('customers.manage'), true);
  assert.equal(perms.includes('employees.manage'), false);
  assert.equal(perms.includes('branches.manage'), false);
  assert.equal(perms.includes('settings.manage'), false);
  assert.equal(perms.includes('tax.configure'), false);
  assert.equal(perms.includes('terminals.manage'), false);
  assert.equal(perms.includes('payments.manage'), false);
});

test('canManageRoleAssignment enforces strict hierarchy', () => {
  assert.equal(canManageRoleAssignment('owner', 'owner'), true);
  assert.equal(canManageRoleAssignment('owner', 'business_admin'), true);
  assert.equal(canManageRoleAssignment('owner', 'cashier'), true);

  assert.equal(canManageRoleAssignment('business_admin', 'owner'), false);
  assert.equal(canManageRoleAssignment('business_admin', 'business_admin'), false);
  assert.equal(canManageRoleAssignment('business_admin', 'branch_manager'), true);
  assert.equal(canManageRoleAssignment('business_admin', 'cashier'), true);

  assert.equal(canManageRoleAssignment('branch_manager', 'cashier'), false);
  assert.equal(canManageRoleAssignment('cashier', 'cashier'), false);
});
