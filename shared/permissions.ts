import type { AllRole, IndustryType, PermissionKey, TenantRole } from './types.ts';

export const ROLE_LABELS: Record<AllRole, string> = {
  platform_admin: 'Platform Administrator',
  owner: 'Business Owner',
  business_admin: 'Business Administrator',
  branch_manager: 'Branch Manager',
  supervisor: 'Supervisor',
  cashier: 'Cashier',
  stock_controller: 'Stock Controller',
  accountant: 'Accountant',
  auditor: 'Auditor',
};

export const INDUSTRY_LABELS: Record<IndustryType, string> = {
  general_retail: 'General Retail',
  supermarket: 'Supermarket',
  convenience: 'Convenience Store',
  wholesale: 'Wholesale Business',
  distribution: 'Distribution',
  restaurant: 'Restaurant',
  hotel: 'Hotel & Hospitality',
  pharmacy: 'Pharmacy',
  clothing: 'Clothing & Apparel',
  electronics: 'Electronics Shop',
  hardware: 'Hardware Store',
  services: 'Service Business',
};

export const INDUSTRY_DEFAULT_MODULES: Record<IndustryType, string[]> = {
  general_retail: ['pos', 'inventory', 'customers', 'suppliers', 'reports'],
  supermarket: ['pos', 'barcodes', 'scales', 'promotions', 'multi_unit', 'inventory'],
  convenience: ['pos', 'barcodes', 'inventory', 'shifts'],
  wholesale: ['pos', 'bulk_pricing', 'tiered_pricing', 'credit_control', 'distribution'],
  distribution: ['inventory', 'transfers', 'credit_control', 'distribution', 'procurement'],
  restaurant: ['pos', 'tables', 'kitchen_orders', 'menus', 'recipes', 'ingredients'],
  hotel: ['pos', 'rooms', 'reservations', 'guest_accounts', 'service_billing'],
  pharmacy: ['pos', 'batch_tracking', 'expiry_alerts', 'lot_numbers', 'prescriptions'],
  clothing: ['pos', 'variants', 'inventory', 'customers'],
  electronics: ['pos', 'serial_tracking', 'warranty', 'inventory', 'customers'],
  hardware: ['pos', 'multi_unit', 'credit_control', 'inventory', 'suppliers'],
  services: ['pos', 'invoicing', 'customers', 'appointments'],
};

const ALL_TENANT_PERMISSIONS: PermissionKey[] = [
  'dashboard.view',
  'sales.create',
  'sales.view',
  'sales.reprint',
  'refunds.request',
  'refunds.approve',
  'discounts.apply',
  'discounts.override',
  'products.view',
  'products.manage',
  'products.view_cost',
  'inventory.view',
  'inventory.adjust',
  'customers.view',
  'customers.manage',
  'suppliers.view',
  'suppliers.manage',
  'employees.manage',
  'branches.manage',
  'expenses.view',
  'expenses.manage',
  'reports.financial',
  'tax.configure',
  'settings.manage',
  'audit.view',
  'payments.manage',
  'terminals.manage',
];

export const TENANT_ROLES: TenantRole[] = [
  'owner',
  'business_admin',
  'branch_manager',
  'supervisor',
  'cashier',
  'stock_controller',
  'accountant',
  'auditor',
];

export function isTenantRole(role: string): role is TenantRole {
  return (TENANT_ROLES as string[]).includes(role);
}

export const ROLE_PERMISSIONS: Record<TenantRole, PermissionKey[]> = {
  owner: ALL_TENANT_PERMISSIONS,
  business_admin: ALL_TENANT_PERMISSIONS.filter((p) => p !== 'settings.manage'),
  branch_manager: [
    'dashboard.view',
    'sales.create',
    'sales.view',
    'sales.reprint',
    'refunds.request',
    'refunds.approve',
    'discounts.apply',
    'discounts.override',
    'products.view',
    'products.manage',
    'products.view_cost',
    'inventory.view',
    'inventory.adjust',
    'customers.view',
    'customers.manage',
    'suppliers.view',
    'suppliers.manage',
    'expenses.view',
    'expenses.manage',
    'reports.financial',
    'audit.view',
    'payments.manage',
  ],
  supervisor: [
    'dashboard.view',
    'sales.create',
    'sales.view',
    'sales.reprint',
    'refunds.request',
    'refunds.approve',
    'discounts.apply',
    'discounts.override',
    'products.view',
    'inventory.view',
    'customers.view',
    'customers.manage',
  ],
  cashier: [
    'sales.create',
    'sales.view',
    'refunds.request',
    'discounts.apply',
    'products.view',
    'inventory.view',
    'customers.view',
  ],
  stock_controller: [
    'dashboard.view',
    'products.view',
    'products.manage',
    'products.view_cost',
    'inventory.view',
    'inventory.adjust',
    'suppliers.view',
    'suppliers.manage',
  ],
  accountant: [
    'dashboard.view',
    'sales.view',
    'products.view',
    'products.view_cost',
    'inventory.view',
    'customers.view',
    'suppliers.view',
    'expenses.view',
    'expenses.manage',
    'reports.financial',
    'tax.configure',
    'payments.manage',
    'audit.view',
  ],
  auditor: [
    'dashboard.view',
    'sales.view',
    'products.view',
    'products.view_cost',
    'inventory.view',
    'customers.view',
    'suppliers.view',
    'expenses.view',
    'reports.financial',
    'audit.view',
  ],
};

export function hasPermission(role: TenantRole | null | undefined, permission: PermissionKey): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function effectivePermissions(
  role: TenantRole,
  customPermissions?: PermissionKey[] | null,
): PermissionKey[] {
  const base = ROLE_PERMISSIONS[role] || [];
  if (!Array.isArray(customPermissions) || customPermissions.length === 0) {
    return base;
  }
  const merged = new Set<PermissionKey>(base);
  for (const p of customPermissions) {
    if ((ALL_TENANT_PERMISSIONS as string[]).includes(p)) {
      // Never allow granting owner-only settings/employees/branches escalation to cashiers via custom flags
      if (role === 'cashier' && ['employees.manage', 'branches.manage', 'settings.manage', 'tax.configure', 'terminals.manage', 'payments.manage'].includes(p)) {
        continue;
      }
      merged.add(p);
    }
  }
  return Array.from(merged);
}

export function isPrivilegedAdminRole(role: TenantRole | null | undefined): boolean {
  return role === 'owner' || role === 'business_admin';
}

export function canManageRoleAssignment(actorRole: TenantRole, targetRole: TenantRole): boolean {
  if (actorRole === 'owner') return true;
  if (actorRole === 'business_admin') {
    return targetRole !== 'owner' && targetRole !== 'business_admin';
  }
  return false;
}

export function canApproveOverride(role: TenantRole | null | undefined): boolean {
  if (!role) return false;
  return ['owner', 'business_admin', 'branch_manager', 'supervisor'].includes(role);
}

export function isOverrideExpired(expiresAtIso: string, nowMs = Date.now()): boolean {
  const expiry = Date.parse(expiresAtIso);
  if (Number.isNaN(expiry)) return true;
  return nowMs >= expiry;
}

export function canManagerApproveLimit(
  role: TenantRole,
  maxRefundCents: number,
  maxDiscountPct: number,
  actionType: 'refund' | 'custom_discount' | 'price_override' | 'drawer_open' | 'cancel_sale' | 'stock_adjustment' | 'cash_reconciliation',
  requestedAmountCents: number,
  requestedDiscountPct = 0,
): { allowed: boolean; reason?: string } {
  if (!canApproveOverride(role)) {
    return { allowed: false, reason: 'Employee role is not authorized to approve manager overrides.' };
  }
  if (actionType === 'refund' && requestedAmountCents > maxRefundCents && role !== 'owner') {
    return {
      allowed: false,
      reason: `Refund exceeds approver limit of KES ${(maxRefundCents / 100).toLocaleString('en-KE')}.`,
    };
  }
  if (actionType === 'custom_discount' && requestedDiscountPct > maxDiscountPct && role !== 'owner') {
    return {
      allowed: false,
      reason: `Discount exceeds approver limit of ${maxDiscountPct}%.`,
    };
  }
  return { allowed: true };
}
