export type AuthEnvironment = 'platform_admin' | 'business_backoffice' | 'pos_terminal';

export type TenantRole =
  | 'owner'
  | 'business_admin'
  | 'branch_manager'
  | 'supervisor'
  | 'cashier'
  | 'stock_controller'
  | 'accountant'
  | 'auditor';

export type AllRole = 'platform_admin' | TenantRole;

export type IndustryType =
  | 'general_retail'
  | 'supermarket'
  | 'convenience'
  | 'wholesale'
  | 'distribution'
  | 'restaurant'
  | 'hotel'
  | 'pharmacy'
  | 'clothing'
  | 'electronics'
  | 'hardware'
  | 'services';

export type PermissionKey =
  | 'dashboard.view'
  | 'sales.create'
  | 'sales.view'
  | 'sales.reprint'
  | 'refunds.request'
  | 'refunds.approve'
  | 'discounts.apply'
  | 'discounts.override'
  | 'products.view'
  | 'products.manage'
  | 'products.view_cost'
  | 'inventory.view'
  | 'inventory.adjust'
  | 'customers.view'
  | 'customers.manage'
  | 'suppliers.view'
  | 'suppliers.manage'
  | 'employees.manage'
  | 'branches.manage'
  | 'expenses.view'
  | 'expenses.manage'
  | 'reports.financial'
  | 'tax.configure'
  | 'settings.manage'
  | 'audit.view'
  | 'payments.manage'
  | 'terminals.manage';

export type OverrideActionType =
  | 'refund'
  | 'custom_discount'
  | 'price_override'
  | 'drawer_open'
  | 'cancel_sale'
  | 'stock_adjustment'
  | 'cash_reconciliation';

export type PaymentMethod = 'cash' | 'mpesa_stk' | 'card' | 'split' | 'credit';
export type PaymentStatus = 'paid_cash' | 'pending_verification' | 'credit_posted' | 'verified' | 'completed' | 'failed';

export interface TenantRecord {
  id: string;
  name: string;
  industry: IndustryType;
  currency: string;
  timezone: string;
  kraPin?: string;
  taxRatePercent: number;
  status: 'pending' | 'active' | 'suspended';
  subscriptionTier: 'starter' | 'growth' | 'enterprise';
  modules: string[];
  ownerUid: string;
  ownerEmail: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type TenantMemberStatus = 'active' | 'invited' | 'suspended' | 'deactivated';

export interface TenantMemberRecord {
  uid: string;
  tenantId: string;
  email: string;
  displayName: string;
  role: TenantRole;
  branchIds: string[];
  status: TenantMemberStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BranchRecord {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  city: string;
  location?: string;
  phone?: string;
  status: 'active' | 'inactive';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type CashierAccountStatus = 'invited' | 'active' | 'suspended' | 'deactivated';

export interface StaffCredentialRecord {
  id: string;
  tenantId: string;
  userId?: string;
  employeeCode: string;
  fullName: string;
  email?: string;
  phone?: string;
  role: TenantRole;
  branchId: string;
  pinSalt?: string;
  pinHash?: string;
  rfidEnabled: boolean;
  maxDiscountPct: number;
  maxRefundCents: number;
  customPermissions?: PermissionKey[];
  accountStatus?: CashierAccountStatus;
  mustChangePassword?: boolean;
  inviteExpiresAt?: string;
  lastLoginAt?: string;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TerminalRecord {
  id: string;
  tenantId: string;
  branchId: string;
  deviceCode: string;
  name: string;
  platform: 'windows_10_11' | 'linux' | 'macos' | 'web_pos';
  credentialHash?: string;
  status: 'active' | 'revoked' | 'pending';
  lastSyncAtIso?: string;
  registeredBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ProductRecord {
  id: string;
  tenantId: string;
  branchId: string;
  sku: string;
  barcode?: string;
  name: string;
  category: string;
  unitPriceCents: number;
  costPriceCents: number;
  taxRatePct: number;
  unit: string;
  stockQty: number;
  lowStockThreshold: number;
  batchNumber?: string;
  expiryDate?: string;
  version: number;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StockMovementRecord {
  id: string;
  tenantId: string;
  productId: string;
  branchId: string;
  type: 'sale' | 'refund' | 'purchase_receipt' | 'adjustment' | 'transfer_in' | 'transfer_out';
  quantityDelta: number;
  unitCostCents: number;
  referenceId?: string;
  reason: string;
  performedBy: string;
  createdAt?: unknown;
}

export interface CustomerRecord {
  id: string;
  tenantId: string;
  branchId: string;
  name: string;
  phone?: string;
  email?: string;
  creditLimitCents: number;
  balanceCents: number;
  loyaltyPoints: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SupplierRecord {
  id: string;
  tenantId: string;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  kraPin?: string;
  paymentTermsDays: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SaleLineItem {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  taxRatePct: number;
  lineTotalCents: number;
}

export interface SaleRecord {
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
  syncStatus: 'synced' | 'offline_queued';
  idempotencyKey: string;
  items: SaleLineItem[];
  itemCount: number;
  createdAt?: unknown;
  createdBy: string;
}

export interface RefundRecord {
  id: string;
  tenantId: string;
  saleId: string;
  receiptNo: string;
  branchId: string;
  amountCents: number;
  reason: string;
  requestedByStaffId: string;
  approvedByStaffId: string;
  overrideId?: string;
  createdAt?: unknown;
  createdBy: string;
}

export interface ExpenseRecord {
  id: string;
  tenantId: string;
  branchId: string;
  category: string;
  description: string;
  amountCents: number;
  payee: string;
  reference?: string;
  recordedBy: string;
  createdAt?: unknown;
}

export interface EmployeeShiftRecord {
  id: string;
  tenantId: string;
  branchId: string;
  terminalId: string;
  staffId: string;
  staffName: string;
  status: 'open' | 'closed';
  openingFloatCents: number;
  totalCashSalesCents?: number;
  totalDigitalSalesCents?: number;
  totalCreditSalesCents?: number;
  totalRefundsCents?: number;
  transactionCount?: number;
  expectedCashCents: number;
  closingCountedCents?: number;
  varianceCents?: number;
  notes?: string;
  openedAtIso: string;
  closedAtIso?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type CashierActivityEventType =
  | 'sale_completed'
  | 'payment_recorded'
  | 'refund_issued'
  | 'discount_applied'
  | 'sale_cancelled'
  | 'sale_voided'
  | 'drawer_opened'
  | 'shift_opened'
  | 'shift_closed'
  | 'cashier_invited'
  | 'cashier_created'
  | 'cashier_updated'
  | 'cashier_suspended'
  | 'cashier_reactivated'
  | 'cashier_deactivated'
  | 'access_reset'
  | 'password_changed';

export interface CashierActivityRecord {
  id: string;
  tenantId: string;
  branchId: string;
  staffId?: string;
  actorUid?: string;
  actorName: string;
  actorRole: string;
  eventType: CashierActivityEventType;
  referenceId?: string;
  amountCents: number;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt?: unknown;
}

export interface ManagerOverrideRecord {
  id: string;
  tenantId: string;
  branchId: string;
  terminalId: string;
  actionType: OverrideActionType;
  requestedByStaffId: string;
  requestedByName: string;
  managerStaffId: string;
  managerName: string;
  decision: 'approved' | 'rejected';
  reason: string;
  amountCents: number;
  targetRef?: string;
  expiresAtIso: string;
  used: boolean;
  createdAt?: unknown;
  createdBy: string;
}

export interface AuditLogRecord {
  id: string;
  tenantId: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  branchId?: string;
  summary: string;
  severity: 'info' | 'warning' | 'critical';
  createdAt?: unknown;
}

export interface PlatformAuditLogRecord {
  id: string;
  actorUid: string;
  actorEmail?: string;
  action: string;
  targetTenantId?: string;
  summary: string;
  severity: 'info' | 'warning' | 'critical';
  createdAt?: unknown;
}

export interface SupportGrantRecord {
  id: string;
  tenantId: string;
  requestedByUid: string;
  requestedByEmail: string;
  reason: string;
  durationMinutes: number;
  expiresAtIso: string;
  status: 'active' | 'revoked' | 'expired';
  createdAt?: unknown;
}

export interface IntegrationStatus {
  id: 'mpesa_daraja' | 'kra_etims' | 'resend_email';
  label: string;
  configured: boolean;
  mode: 'sandbox' | 'production' | 'unconfigured';
  missingKeys: string[];
  description: string;
}

export interface CartItem {
  product: ProductRecord;
  quantity: number;
  overrideUnitPriceCents?: number;
  discountPct: number;
}
