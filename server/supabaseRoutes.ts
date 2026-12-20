import type { Express, NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  hasPermission,
  INDUSTRY_DEFAULT_MODULES,
  canApproveOverride,
  canManagerApproveLimit,
  isOverrideExpired,
  isTenantRole,
} from '../shared/permissions.ts';
import type { IndustryType, OverrideActionType, PermissionKey, TenantRole } from '../shared/types.ts';
import {
  makeSafeId,
  OverrideActionTypeSchema,
  StrongPasswordSchema,
  TenantRoleSchema,
} from '../shared/validation.ts';
import {
  clearPendingSignupCookie,
  clearRefreshCookies,
  createAdminClient,
  createAnonClient,
  createUserClient,
  getSupabaseConfigStatus,
  parseCookies,
  PENDING_SIGNUP_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  sendSupabaseUnconfigured,
  serializeAuthUser,
  setPendingSignupCookie,
  setRefreshCookies,
  verifyCookieCsrf,
} from './supabase.ts';
import {
  getEmailConfigStatus,
  sendPasswordResetOtpEmail,
  sendReceiptEmail,
  sendStaffInviteEmail,
  sendVerificationOtpEmail,
} from './email.ts';
import {
  consumeResetGrant,
  createSupabaseOtpStore,
  issueOtp,
  normalizeEmail,
  verifyOtp,
} from './otpService.ts';
import {
  asyncHandler,
  checkLockout,
  clearLockout,
  deletePendingSignup,
  getPendingSignup,
  hashSecretScrypt,
  logSecurityEvent,
  recordLockoutFailure,
  storePendingSignup,
  verifyHmacEnvelope,
  verifySecretScrypt,
} from './securityHelpers.ts';
import {
  computeShiftTotals,
  scopeWorkspaceForRole,
  writeCashierActivity,
} from './cashierRoutes.ts';

export interface AuthedRequest extends Request {
  authUser?: User;
  userClient?: SupabaseClient;
  accessToken?: string;
}

function hashPinScrypt(pin: string): { salt: string; hash: string } {
  return hashSecretScrypt(pin);
}

function getAppBaseUrl(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured.startsWith('http')) {
    return configured.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').toString().split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').toString().split(',')[0].trim();
  return `${proto}://${host}`;
}

function mapSupabaseAuthFailure(err: { message?: string; code?: string; status?: number } | null): {
  status: number;
  code: string;
  message: string;
} {
  const msg = err?.message || 'Authentication failed.';
  const rawCode = (err?.code || '').toLowerCase();
  const lower = msg.toLowerCase();

  if (lower.includes('invalid login credentials') || rawCode === 'invalid_credentials') {
    return { status: 401, code: 'invalid_credentials', message: 'Invalid email or password.' };
  }
  if (lower.includes('email not confirmed') || rawCode === 'email_not_confirmed') {
    return { status: 403, code: 'email_not_confirmed', message: 'Please confirm your email address before signing in.' };
  }
  if (lower.includes('already registered') || rawCode === 'user_already_exists' || rawCode === 'email_exists') {
    return { status: 409, code: 'email_in_use', message: 'An account is already registered with this email address.' };
  }
  if (lower.includes('password') && (lower.includes('weak') || lower.includes('short') || lower.includes('least'))) {
    return { status: 400, code: 'weak_password', message: msg };
  }
  if (lower.includes('rate limit') || err?.status === 429 || rawCode === 'over_email_send_rate_limit') {
    return { status: 429, code: 'account_locked', message: 'Too many requests. Please wait a moment and try again.' };
  }
  if (lower.includes('expired') || lower.includes('invalid token') || rawCode === 'otp_expired') {
    return { status: 400, code: 'invalid_reset_link', message: 'This verification or recovery link has expired or is invalid.' };
  }
  if (lower.includes('banned') || lower.includes('disabled')) {
    return { status: 403, code: 'account_disabled', message: 'This account has been disabled.' };
  }
  return { status: err?.status && err.status >= 400 && err.status < 600 ? err.status : 400, code: 'unexpected', message: msg };
}

function mapTenant(r: Record<string, unknown>) {
  return {
    id: r.id,
    name: r.name,
    industry: r.industry,
    currency: r.currency,
    timezone: r.timezone,
    ...(r.kra_pin ? { kraPin: r.kra_pin } : {}),
    taxRatePercent: Number(r.tax_rate_percent ?? 16),
    status: r.status,
    subscriptionTier: r.subscription_tier,
    modules: r.modules || {},
    ownerUid: r.owner_uid,
    ownerEmail: r.owner_email || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapBranch(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    name: r.name,
    code: r.code,
    city: r.city,
    ...(r.location ? { location: r.location } : {}),
    ...(r.phone ? { phone: r.phone } : {}),
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapMember(r: Record<string, unknown>) {
  return {
    uid: r.user_id,
    tenantId: r.tenant_id,
    email: r.email || '',
    displayName: r.display_name || '',
    role: r.role,
    branchIds: Array.isArray(r.branch_ids) ? r.branch_ids : [],
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapStaff(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    ...(r.user_id ? { userId: r.user_id } : {}),
    employeeCode: r.employee_code,
    fullName: r.full_name,
    ...(r.email ? { email: r.email } : {}),
    ...(r.phone ? { phone: r.phone } : {}),
    role: r.role,
    branchId: r.branch_id,
    rfidEnabled: Boolean(r.rfid_enabled),
    maxDiscountPct: Number(r.max_discount_pct ?? 0),
    maxRefundCents: Number(r.max_refund_cents ?? 0),
    ...(Array.isArray(r.custom_permissions) ? { customPermissions: r.custom_permissions } : {}),
    accountStatus: r.account_status || (r.active ? 'active' : 'deactivated'),
    mustChangePassword: Boolean(r.must_change_password),
    ...(r.invite_expires_at ? { inviteExpiresAt: r.invite_expires_at } : {}),
    ...(r.last_login_at ? { lastLoginAt: r.last_login_at } : {}),
    active: Boolean(r.active),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapTerminal(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    deviceCode: r.device_code,
    name: r.name,
    platform: r.platform,
    status: r.status,
    ...(r.last_sync_at_iso ? { lastSyncAtIso: r.last_sync_at_iso } : {}),
    registeredBy: r.registered_by || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapProduct(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    sku: r.sku,
    ...(r.barcode ? { barcode: r.barcode } : {}),
    name: r.name,
    category: r.category,
    unitPriceCents: Number(r.unit_price_cents ?? 0),
    costPriceCents: Number(r.cost_price_cents ?? 0),
    taxRatePct: Number(r.tax_rate_pct ?? 0),
    unit: r.unit || 'pcs',
    stockQty: Number(r.stock_qty ?? 0),
    lowStockThreshold: Number(r.low_stock_threshold ?? 0),
    ...(r.batch_number ? { batchNumber: r.batch_number } : {}),
    ...(r.expiry_date ? { expiryDate: r.expiry_date } : {}),
    version: Number(r.version ?? 1),
    active: Boolean(r.active),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapStockMovement(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    productId: r.product_id,
    branchId: r.branch_id,
    type: r.type,
    quantityDelta: Number(r.quantity_delta ?? 0),
    unitCostCents: Number(r.unit_cost_cents ?? 0),
    referenceId: r.reference_id,
    reason: r.reason,
    performedBy: r.performed_by || '',
    createdAt: r.created_at,
  };
}

function mapCustomer(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    name: r.name,
    ...(r.phone ? { phone: r.phone } : {}),
    ...(r.email ? { email: r.email } : {}),
    creditLimitCents: Number(r.credit_limit_cents ?? 0),
    balanceCents: Number(r.balance_cents ?? 0),
    loyaltyPoints: Number(r.loyalty_points ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapSupplier(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    name: r.name,
    ...(r.contact_name ? { contactName: r.contact_name } : {}),
    ...(r.phone ? { phone: r.phone } : {}),
    ...(r.email ? { email: r.email } : {}),
    ...(r.kra_pin ? { kraPin: r.kra_pin } : {}),
    paymentTermsDays: Number(r.payment_terms_days ?? 30),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapSale(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    receiptNo: r.receipt_no,
    branchId: r.branch_id,
    terminalId: r.terminal_id,
    cashierStaffId: r.cashier_staff_id,
    cashierName: r.cashier_name,
    ...(r.customer_id ? { customerId: r.customer_id } : {}),
    subtotalCents: Number(r.subtotal_cents ?? 0),
    discountCents: Number(r.discount_cents ?? 0),
    taxCents: Number(r.tax_cents ?? 0),
    totalCents: Number(r.total_cents ?? 0),
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    cashTenderedCents: Number(r.cash_tendered_cents ?? 0),
    changeDueCents: Number(r.change_due_cents ?? 0),
    ...(r.override_id ? { overrideId: r.override_id } : {}),
    syncStatus: r.sync_status,
    idempotencyKey: r.idempotency_key,
    items: Array.isArray(r.items) ? r.items : [],
    itemCount: Number(r.item_count ?? 0),
    createdBy: r.created_by || '',
    createdAt: r.created_at,
  };
}

function mapRefund(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    saleId: r.sale_id,
    receiptNo: r.receipt_no,
    branchId: r.branch_id,
    amountCents: Number(r.amount_cents ?? 0),
    reason: r.reason,
    requestedByStaffId: r.requested_by_staff_id,
    approvedByStaffId: r.approved_by_staff_id,
    ...(r.override_id ? { overrideId: r.override_id } : {}),
    createdBy: r.created_by || '',
    createdAt: r.created_at,
  };
}

function mapExpense(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    category: r.category,
    description: r.description,
    amountCents: Number(r.amount_cents ?? 0),
    payee: r.payee,
    ...(r.reference ? { reference: r.reference } : {}),
    recordedBy: r.recorded_by || '',
    createdAt: r.created_at,
  };
}

function mapShift(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    terminalId: r.terminal_id,
    staffId: r.staff_id,
    staffName: r.staff_name,
    status: r.status,
    openingFloatCents: Number(r.opening_float_cents ?? 0),
    totalCashSalesCents: Number(r.total_cash_sales_cents ?? 0),
    totalDigitalSalesCents: Number(r.total_digital_sales_cents ?? 0),
    totalCreditSalesCents: Number(r.total_credit_sales_cents ?? 0),
    totalRefundsCents: Number(r.total_refunds_cents ?? 0),
    transactionCount: Number(r.transaction_count ?? 0),
    expectedCashCents: Number(r.expected_cash_cents ?? 0),
    ...(r.closing_counted_cents !== null && r.closing_counted_cents !== undefined
      ? { closingCountedCents: Number(r.closing_counted_cents) }
      : {}),
    ...(r.variance_cents !== null && r.variance_cents !== undefined
      ? { varianceCents: Number(r.variance_cents) }
      : {}),
    ...(r.notes ? { notes: String(r.notes) } : {}),
    openedAtIso: r.opened_at_iso,
    ...(r.closed_at_iso ? { closedAtIso: r.closed_at_iso } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapOverride(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    terminalId: r.terminal_id,
    actionType: r.action_type,
    requestedByStaffId: r.requested_by_staff_id,
    requestedByName: r.requested_by_name,
    managerStaffId: r.manager_staff_id,
    managerName: r.manager_name,
    decision: r.decision,
    reason: r.reason,
    amountCents: Number(r.amount_cents ?? 0),
    ...(r.target_ref ? { targetRef: r.target_ref } : {}),
    expiresAtIso: r.expires_at_iso,
    used: Boolean(r.used),
    createdBy: r.created_by || '',
    createdAt: r.created_at,
  };
}

function mapAudit(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    actorUid: r.actor_uid || '',
    actorEmail: r.actor_email || '',
    actorRole: r.actor_role,
    action: r.action,
    resourceType: r.resource_type,
    ...(r.resource_id ? { resourceId: r.resource_id } : {}),
    ...(r.branch_id ? { branchId: r.branch_id } : {}),
    summary: r.summary,
    severity: r.severity,
    createdAt: r.created_at,
  };
}

const SignupSchema = z.object({
  email: z.string().email().max(200),
  password: StrongPasswordSchema,
  fullName: z.string().trim().min(2).max(120),
});

const LoginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(160),
  rememberMe: z.boolean().optional().default(true),
});

const EmailSchema = z.object({
  email: z.string().email().max(200),
});

const VerifyOtpSchema = z.object({
  email: z.string().email().max(200),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
});

const ResetPasswordSchema = z.object({
  email: z.string().email().max(200),
  resetGrant: z.string().trim().min(20).max(512),
  newPassword: StrongPasswordSchema,
});

const CreateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  industry: z.enum([
    'general_retail',
    'supermarket',
    'convenience',
    'wholesale',
    'distribution',
    'restaurant',
    'hotel',
    'pharmacy',
    'clothing',
    'electronics',
    'hardware',
    'services',
  ]),
  taxRatePercent: z.number().min(0).max(50).default(16),
  kraPin: z.string().max(20).optional(),
  subscriptionTier: z.enum(['starter', 'growth']).default('starter'),
  initialBranchName: z.string().trim().min(2).max(120),
  initialBranchCity: z.string().trim().min(2).max(80),
  initialBranchCode: z.string().trim().min(2).max(24),
});

const BranchCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().min(2).max(24),
  city: z.string().trim().min(2).max(80),
  location: z.string().max(180).optional(),
  phone: z.string().max(32).optional(),
});

const StaffCreateSchema = z.object({
  employeeCode: z.string().trim().min(2).max(24),
  fullName: z.string().trim().min(2).max(120),
  role: TenantRoleSchema,
  branchId: z.string().min(2).max(128),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.'),
  rfidEnabled: z.boolean().default(false),
  maxDiscountPct: z.number().min(0).max(100).default(0),
  maxRefundCents: z.number().int().min(0).default(0),
});

const TerminalCreateSchema = z.object({
  branchId: z.string().min(2).max(128),
  deviceCode: z.string().trim().min(2).max(32),
  name: z.string().trim().min(2).max(100),
  platform: z.enum(['windows_10_11', 'linux', 'macos', 'web_pos']),
});

const ProductCreateSchema = z.object({
  branchId: z.string().min(2).max(128),
  sku: z.string().trim().min(1).max(48),
  barcode: z.string().max(64).optional(),
  name: z.string().trim().min(1).max(140),
  category: z.string().trim().min(1).max(80),
  unitPriceCents: z.number().int().min(0),
  costPriceCents: z.number().int().min(0),
  taxRatePct: z.number().min(0).max(50),
  unit: z.string().trim().min(1).max(24),
  stockQty: z.number().int().min(0, 'Opening stock cannot be negative.'),
  lowStockThreshold: z.number().int().min(0),
  batchNumber: z.string().max(64).optional(),
  expiryDate: z.string().max(32).optional(),
});

const ProductUpdateSchema = z.object({
  name: z.string().trim().min(1).max(140),
  category: z.string().trim().min(1).max(80),
  sku: z.string().trim().min(1).max(48),
  barcode: z.string().max(64).optional(),
  unitPriceCents: z.number().int().min(0),
  costPriceCents: z.number().int().min(0),
  taxRatePct: z.number().min(0).max(50),
  unit: z.string().trim().min(1).max(24),
  lowStockThreshold: z.number().int().min(0),
  batchNumber: z.string().max(64).optional(),
  expiryDate: z.string().max(32).optional(),
});

const AdjustStockSchema = z.object({
  quantityDelta: z.number().int().refine((n) => n !== 0, 'Delta cannot be zero.'),
  reason: z.string().trim().min(2).max(240),
});

const ReceiveStockSchema = z.object({
  supplierName: z.string().trim().min(1).max(140),
  quantityReceived: z.number().int().min(1),
  unitCostCents: z.number().int().min(0),
  referenceNo: z.string().max(128).default(''),
});

const CustomerCreateSchema = z.object({
  branchId: z.string().min(2).max(128),
  name: z.string().trim().min(2).max(120),
  phone: z.string().max(32).optional(),
  email: z.string().max(200).optional(),
  creditLimitCents: z.number().int().min(0).default(0),
});

const SupplierCreateSchema = z.object({
  name: z.string().trim().min(2).max(140),
  contactName: z.string().max(120).optional(),
  phone: z.string().max(32).optional(),
  email: z.string().max(200).optional(),
  kraPin: z.string().max(20).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
});

const ExpenseCreateSchema = z.object({
  branchId: z.string().min(2).max(128),
  category: z.string().trim().min(1).max(64),
  description: z.string().trim().min(1).max(240),
  amountCents: z.number().int().min(1),
  payee: z.string().trim().min(1).max(120),
  reference: z.string().max(80).optional(),
});

const SaleCreateSchema = z.object({
  saleId: z.string().min(2).max(128).optional(),
  receiptNo: z.string().trim().min(2).max(64),
  branchId: z.string().min(2).max(128),
  terminalId: z.string().min(1).max(128),
  cashierStaffId: z.string().min(1).max(128),
  cashierName: z.string().min(1).max(120),
  customerId: z.string().max(128).optional(),
  subtotalCents: z.number().int().min(0),
  discountCents: z.number().int().min(0),
  taxCents: z.number().int().min(0),
  totalCents: z.number().int().min(0),
  paymentMethod: z.enum(['cash', 'mpesa_stk', 'card', 'split', 'credit']),
  paymentStatus: z.enum(['paid_cash', 'completed', 'pending_verification', 'credit_posted', 'verified', 'failed']),
  cashTenderedCents: z.number().int().min(0),
  changeDueCents: z.number().int().min(0),
  overrideId: z.string().max(128).optional(),
  syncStatus: z.enum(['synced', 'offline_queued']).default('synced'),
  idempotencyKey: z.string().min(4).max(128),
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(500),
  itemCount: z.number().int().min(1),
});

const OverrideCreateSchema = z.object({
  branchId: z.string().min(2).max(128),
  terminalId: z.string().min(1).max(128),
  actionType: OverrideActionTypeSchema,
  requestedByStaffId: z.string().min(1).max(128),
  requestedByName: z.string().min(1).max(120),
  managerStaffId: z.string().min(1).max(128),
  managerName: z.string().min(1).max(120),
  managerPin: z.string().regex(/^\d{4,6}$/, 'Manager PIN must be 4 to 6 digits.'),
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().min(2).max(240),
  amountCents: z.number().int().min(0),
  discountPct: z.number().min(0).max(100).optional(),
  targetRef: z.string().max(128).optional(),
  ttlMinutes: z.number().int().min(1).max(15).default(5),
});

const RefundCreateSchema = z.object({
  saleId: z.string().min(2).max(128),
  receiptNo: z.string().min(2).max(64),
  branchId: z.string().min(2).max(128),
  amountCents: z.number().int().min(1),
  reason: z.string().trim().min(2).max(240),
  requestedByStaffId: z.string().min(1).max(128),
  approvedByStaffId: z.string().min(1).max(128),
  overrideId: z.string().max(128).optional(),
});

const ShiftOpenSchema = z.object({
  branchId: z.string().min(2).max(128),
  terminalId: z.string().min(1).max(128),
  staffId: z.string().min(1).max(128),
  staffName: z.string().min(1).max(120),
  openingFloatCents: z.number().int().min(0),
});

const ShiftCloseSchema = z.object({
  closingCountedCents: z.number().int().min(0),
  expectedCashCents: z.number().int(),
});

export async function requireUser(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!getSupabaseConfigStatus().configured) {
    sendSupabaseUnconfigured(res);
    return;
  }
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ code: 'unauthorized', error: 'Authentication required.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ code: 'unauthorized', error: 'Authentication token missing.' });
    return;
  }
  try {
    const anon = createAnonClient();
    const { data, error } = await anon.auth.getUser(token);
    if (error || !data.user) {
      res.status(401).json({ code: 'session_expired', error: 'Your session expired. Sign in again.' });
      return;
    }
    if (!data.user.email_confirmed_at) {
      res.status(403).json({
        code: 'email_not_confirmed',
        error: 'Verify your email with the 6-digit code before accessing your account.',
      });
      return;
    }
    req.authUser = data.user;
    req.accessToken = token;
    req.userClient = createUserClient(token);
    next();
  } catch {
    res.status(401).json({ code: 'unauthorized', error: 'Unable to validate session.' });
  }
}

export async function resolveTenantAccess(
  db: SupabaseClient,
  user: User,
  tenantId: string,
): Promise<{ ok: true; role: TenantRole; tenantStatus: string } | { ok: false; status: number; error: string }> {
  const { data: tenantRow, error: tErr } = await db
    .from('tenants')
    .select('id, owner_uid, status')
    .eq('id', tenantId)
    .maybeSingle();

  if (tErr || !tenantRow) {
    return { ok: false, status: 403, error: 'You do not have access to this business workspace.' };
  }

  const tenantStatus = String(tenantRow.status || 'active');
  if (tenantStatus === 'suspended') {
    return { ok: false, status: 403, error: 'This business workspace is currently suspended.' };
  }

  if (String(tenantRow.owner_uid) === user.id) {
    return { ok: true, role: 'owner', tenantStatus };
  }

  const { data: memberRow, error: mErr } = await db
    .from('tenant_members')
    .select('role, status')
    .eq('tenant_id', tenantId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (mErr || !memberRow || memberRow.status !== 'active') {
    return { ok: false, status: 403, error: 'Active membership is required to access this workspace.' };
  }

  const rawRole = String(memberRow.role || '');
  if (!isTenantRole(rawRole)) {
    return { ok: false, status: 403, error: 'Account role is not recognized.' };
  }

  return { ok: true, role: rawRole, tenantStatus };
}

async function authorizeTenant(
  req: AuthedRequest,
  res: Response,
  tenantId: string,
  requiredPermission?: PermissionKey,
): Promise<{ role: TenantRole } | null> {
  const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
  if (!access.ok) {
    logSecurityEvent({
      event: 'tenant_access_denied',
      outcome: 'blocked',
      actor: req.authUser?.id,
      tenantId,
      detail: requiredPermission || 'membership',
    });
    res.status(access.status).json({ error: access.error });
    return null;
  }
  if (requiredPermission && !hasPermission(access.role, requiredPermission)) {
    logSecurityEvent({
      event: 'permission_denied',
      outcome: 'blocked',
      actor: req.authUser?.id,
      tenantId,
      detail: `role=${access.role} missing=${requiredPermission}`,
    });
    res.status(403).json({ error: 'You do not have permission to perform this action.' });
    return null;
  }
  return { role: access.role };
}

async function writeAudit(
  db: SupabaseClient,
  user: User,
  tenantId: string,
  input: {
    actorRole: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    branchId?: string;
    summary: string;
    severity?: 'info' | 'warning' | 'critical';
  },
) {
  try {
    await db.from('audit_logs').insert({
      id: makeSafeId('aud'),
      tenant_id: tenantId,
      actor_uid: user.id,
      actor_email: user.email || '',
      actor_role: input.actorRole,
      action: input.action.slice(0, 100),
      resource_type: input.resourceType.slice(0, 64),
      resource_id: input.resourceId || null,
      branch_id: input.branchId || null,
      summary: input.summary.slice(0, 300),
      severity: input.severity || 'info',
    });
  } catch {
  }
}

export function registerSupabaseRoutes(app: Express, authLimiter: (req: Request, res: Response, next: NextFunction) => void): void {
  const handleOtpStoreError = (res: Response, err: unknown): void => {
    const raw = err instanceof Error ? err.message : 'Unable to process verification code.';
    const lower = raw.toLowerCase();
    if (
      lower.includes('email_verification_otps') &&
      (lower.includes('does not exist') || lower.includes('schema cache') || lower.includes('could not find'))
    ) {
      res.status(503).json({
        code: 'OTP_TABLE_MISSING',
        error: 'The OTP verification table is not set up yet. Run supabase/migrations/002_email_otps.sql in your Supabase SQL Editor.',
      });
      return;
    }
    res.status(500).json({ code: 'unexpected', error: raw });
  };

  const getOtpContext = (res: Response): { admin: SupabaseClient; store: ReturnType<typeof createSupabaseOtpStore> } | null => {
    if (!getSupabaseConfigStatus().configured) {
      sendSupabaseUnconfigured(res);
      return null;
    }
    const admin = createAdminClient();
    if (!admin) {
      res.status(503).json({
        code: 'OTP_ADMIN_KEY_REQUIRED',
        error: 'Add SUPABASE_SERVICE_ROLE_KEY in AI Studio Secrets to enable 6-digit OTP verification and password resets.',
        missingKeys: ['SUPABASE_SERVICE_ROLE_KEY'],
      });
      return null;
    }
    const emailStatus = getEmailConfigStatus();
    if (!emailStatus.configured) {
      res.status(503).json({
        code: 'RESEND_NOT_CONFIGURED',
        error: 'Resend is not configured yet. Add RESEND_API_KEY and RESEND_FROM_EMAIL in AI Studio Secrets to send 6-digit verification codes.',
        missingKeys: emailStatus.missingKeys,
      });
      return null;
    }
    return { admin, store: createSupabaseOtpStore(admin) };
  };

  const findAuthUserByEmail = async (admin: SupabaseClient, email: string): Promise<User | null> => {
    const target = normalizeEmail(email);
    let page = 1;
    const perPage = 200;
    while (page <= 10) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
      if (error || !data?.users?.length) return null;
      const found = data.users.find((u) => (u.email || '').toLowerCase() === target);
      if (found) return found;
      if (data.users.length < perPage) return null;
      page += 1;
    }
    return null;
  };

  app.get('/api/auth/status', (_req, res) => {
    const status = getSupabaseConfigStatus();
    const emailStatus = getEmailConfigStatus();
    const serviceRoleConfigured = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
    res.json({
      provider: 'supabase',
      configured: status.configured,
      missingKeys: status.missingKeys,
      serviceRoleConfigured,
      otpReady: status.configured && serviceRoleConfigured && emailStatus.configured,
      email: emailStatus,
    });
  });

  app.post('/api/auth/signup', authLimiter, async (req, res) => {
    const ctx = getOtpContext(res);
    if (!ctx) return;
    const parsed = SignupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'weak_password', error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
      return;
    }
    const normalizedEmail = normalizeEmail(parsed.data.email);

    let existingUser: User | null;
    try {
      existingUser = await findAuthUserByEmail(ctx.admin, normalizedEmail);
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (existingUser) {
      if (Boolean(existingUser.email_confirmed_at)) {
        res.status(409).json({
          code: 'email_in_use',
          error: 'An account is already registered with this email address.',
        });
        return;
      }
      // Legacy unverified account created before OTP-first signup: send a fresh OTP without overwriting it.
      let legacyIssued;
      try {
        legacyIssued = await issueOtp(ctx.store, {
          email: normalizedEmail,
          userId: existingUser.id,
          purpose: 'email_verification',
        });
      } catch (err) {
        handleOtpStoreError(res, err);
        return;
      }
      if (!legacyIssued.ok) {
        res.status(429).json({
          code: 'resend_cooldown',
          retryAfterSeconds: legacyIssued.retryAfterSeconds,
          error: `Please wait ${legacyIssued.retryAfterSeconds}s before requesting another code.`,
        });
        return;
      }
      try {
        await sendVerificationOtpEmail({
          to: normalizedEmail,
          fullName:
            typeof existingUser.user_metadata?.full_name === 'string'
              ? existingUser.user_metadata.full_name
              : parsed.data.fullName,
          code: legacyIssued.code,
          expiresMinutes: 10,
        });
      } catch (emailErr) {
        await ctx.store.invalidateActive(normalizedEmail, 'email_verification', new Date().toISOString()).catch(() => {});
        res.status(502).json({
          code: 'email_delivery_failed',
          error:
            emailErr instanceof Error
              ? `Resend could not send your 6-digit code: ${emailErr.message}`
              : 'Unable to deliver verification email.',
        });
        return;
      }
      res.status(202).json({
        user: null,
        pendingEmail: normalizedEmail,
        accountCreated: false,
        accessToken: null,
        needsVerification: true,
        expiresInSeconds: legacyIssued.expiresInSeconds,
        resendCooldownSeconds: legacyIssued.resendCooldownSeconds,
        emailProvider: 'resend',
      });
      return;
    }

    // Do NOT create the Supabase Auth user or store any profile/business data yet.
    // Issue a 6-digit OTP first (user_id = null); the account is only created once verified.
    let issued;
    try {
      issued = await issueOtp(ctx.store, {
        email: normalizedEmail,
        userId: null,
        purpose: 'email_verification',
      });
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!issued.ok) {
      res.status(429).json({
        code: 'resend_cooldown',
        retryAfterSeconds: issued.retryAfterSeconds,
        error: `Please wait ${issued.retryAfterSeconds}s before requesting another code.`,
      });
      return;
    }

    try {
      await sendVerificationOtpEmail({
        to: normalizedEmail,
        fullName: parsed.data.fullName,
        code: issued.code,
        expiresMinutes: 10,
      });
    } catch (emailErr) {
      await ctx.store.invalidateActive(normalizedEmail, 'email_verification', new Date().toISOString()).catch(() => {});
      res.status(502).json({
        code: 'email_delivery_failed',
        error:
          emailErr instanceof Error
            ? `Resend could not send your 6-digit code. No account was created: ${emailErr.message}`
            : 'Email delivery failed. No account was created.',
      });
      return;
    }

    const nowMs = Date.now();
    const encryptedPending = storePendingSignup(
      {
        email: normalizedEmail,
        password: parsed.data.password,
        fullName: parsed.data.fullName,
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + 15 * 60_000,
      },
      nowMs,
    );
    setPendingSignupCookie(res, encryptedPending, 900);

    logSecurityEvent({
      event: 'signup_otp_sent',
      outcome: 'success',
      detail: 'account_deferred_until_otp_verified',
    });

    res.status(202).json({
      user: null,
      pendingEmail: normalizedEmail,
      accountCreated: false,
      accessToken: null,
      needsVerification: true,
      expiresInSeconds: issued.expiresInSeconds,
      resendCooldownSeconds: issued.resendCooldownSeconds,
      emailProvider: 'resend',
    });
  });

  app.post('/api/auth/login', authLimiter, asyncHandler(async (req, res) => {
    if (!getSupabaseConfigStatus().configured) {
      sendSupabaseUnconfigured(res);
      return;
    }
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'invalid_credentials', error: 'Enter a valid email and password.' });
      return;
    }
    const normalizedEmail = normalizeEmail(parsed.data.email);
    const lockKey = `login:${normalizedEmail}:${req.ip || 'unknown'}`;
    const lock = checkLockout(lockKey);
    if (lock.locked) {
      logSecurityEvent({ event: 'login_locked', outcome: 'blocked', detail: `retryAfter=${lock.retryAfterSeconds}s` });
      res.status(429).json({
        code: 'account_locked',
        retryAfterSeconds: lock.retryAfterSeconds,
        error: `Too many failed sign-in attempts. Please wait ${lock.retryAfterSeconds}s before trying again.`,
      });
      return;
    }
    try {
      const supabase = createAnonClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password: parsed.data.password,
      });
      if (error || !data.user || !data.session) {
        const lockedNow = recordLockoutFailure(lockKey, 5, 5 * 60_000);
        logSecurityEvent({
          event: lockedNow ? 'login_lockout_triggered' : 'login_failed',
          outcome: lockedNow ? 'alert' : 'failure',
        });
        const mapped = mapSupabaseAuthFailure(error);
        res.status(mapped.status).json({
          code: mapped.code,
          error: mapped.code === 'email_not_confirmed'
            ? 'Please verify your email address with your 6-digit code before signing in.'
            : mapped.message,
          ...(mapped.code === 'email_not_confirmed' ? { email: normalizedEmail } : {}),
        });
        return;
      }
      if (!data.user.email_confirmed_at) {
        logSecurityEvent({ event: 'login_blocked_unverified', outcome: 'blocked', actor: data.user.id });
        res.status(403).json({
          code: 'email_not_confirmed',
          email: normalizedEmail,
          error: 'Please verify your email address with your 6-digit code before signing in.',
        });
        return;
      }
      clearLockout(lockKey);
      logSecurityEvent({ event: 'login_success', outcome: 'success', actor: data.user.id });
      setRefreshCookies(res, data.session.refresh_token, parsed.data.rememberMe);
      res.json({
        user: serializeAuthUser(data.user),
        accessToken: data.session.access_token,
        expiresAt: data.session.expires_at ?? null,
      });
    } catch (err) {
      handleOtpStoreError(res, err);
    }
  }));

  app.post('/api/auth/refresh', async (req, res) => {
    if (!getSupabaseConfigStatus().configured) {
      res.json({ user: null, accessToken: null, configured: false });
      return;
    }
    if (!verifyCookieCsrf(req)) {
      res.status(403).json({ code: 'unauthorized', error: 'Invalid session request origin.' });
      return;
    }
    const cookies = parseCookies(req);
    const refreshToken = cookies[REFRESH_COOKIE_NAME];
    if (!refreshToken) {
      res.status(401).json({ code: 'session_expired', error: 'No active session.' });
      return;
    }
    const rememberMe = cookies.r360_rm !== '0';
    try {
      const supabase = createAnonClient();
      const { data, error } = await supabase.auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data.session || !data.user) {
        clearRefreshCookies(res);
        res.status(401).json({ code: 'session_expired', error: 'Your session expired. Sign in again.' });
        return;
      }
      if (!data.user.email_confirmed_at) {
        clearRefreshCookies(res);
        res.status(403).json({
          code: 'email_not_confirmed',
          error: 'Please verify your email address before accessing your account.',
        });
        return;
      }
      setRefreshCookies(res, data.session.refresh_token, rememberMe);
      res.json({
        user: serializeAuthUser(data.user),
        accessToken: data.session.access_token,
        expiresAt: data.session.expires_at ?? null,
        configured: true,
      });
    } catch (err) {
      handleOtpStoreError(res, err);
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    if (!verifyCookieCsrf(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    clearRefreshCookies(res);
    if (getSupabaseConfigStatus().configured) {
      const authHeader = req.headers.authorization || '';
      if (authHeader.startsWith('Bearer ')) {
        try {
          const client = createUserClient(authHeader.slice(7).trim());
          await client.auth.signOut({ scope: 'local' });
        } catch {
        }
      }
    }
    res.json({ signedOut: true });
  });

  app.get('/api/auth/me', requireUser, (req: AuthedRequest, res) => {
    res.json({ user: serializeAuthUser(req.authUser!) });
  });

  app.post('/api/auth/forgot-password', authLimiter, async (req, res) => {
    const ctx = getOtpContext(res);
    if (!ctx) return;
    const parsed = EmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    const normalizedEmail = normalizeEmail(parsed.data.email);
    let user: User | null;
    try {
      user = await findAuthUserByEmail(ctx.admin, normalizedEmail);
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!user) {
      res.json({ sent: true, expiresInSeconds: 600, resendCooldownSeconds: 60, emailProvider: 'resend' });
      return;
    }

    let issued;
    try {
      issued = await issueOtp(ctx.store, {
        email: normalizedEmail,
        userId: user.id,
        purpose: 'password_reset',
      });
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!issued.ok) {
      res.status(429).json({
        code: 'resend_cooldown',
        retryAfterSeconds: issued.retryAfterSeconds,
        error: `Please wait ${issued.retryAfterSeconds}s before requesting another reset code.`,
      });
      return;
    }

    try {
      await sendPasswordResetOtpEmail({
        to: normalizedEmail,
        code: issued.code,
        expiresMinutes: 10,
      });
    } catch (emailErr) {
      res.status(502).json({
        code: 'email_delivery_failed',
        error: emailErr instanceof Error ? `Resend could not send your reset code: ${emailErr.message}` : 'Unable to deliver reset code.',
      });
      return;
    }

    res.json({
      sent: true,
      expiresInSeconds: issued.expiresInSeconds,
      resendCooldownSeconds: issued.resendCooldownSeconds,
      emailProvider: 'resend',
    });
  });

  app.post('/api/auth/resend-verification', authLimiter, async (req, res) => {
    const ctx = getOtpContext(res);
    if (!ctx) return;
    const parsed = EmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    const normalizedEmail = normalizeEmail(parsed.data.email);
    const cookies = parseCookies(req);
    const pending = getPendingSignup(normalizedEmail, cookies[PENDING_SIGNUP_COOKIE_NAME]);

    if (pending) {
      let issued;
      try {
        issued = await issueOtp(ctx.store, {
          email: normalizedEmail,
          userId: null,
          purpose: 'email_verification',
        });
      } catch (err) {
        handleOtpStoreError(res, err);
        return;
      }
      if (!issued.ok) {
        res.status(429).json({
          code: 'resend_cooldown',
          retryAfterSeconds: issued.retryAfterSeconds,
          error: `Please wait ${issued.retryAfterSeconds}s before requesting another code.`,
        });
        return;
      }
      try {
        await sendVerificationOtpEmail({
          to: normalizedEmail,
          fullName: pending.fullName,
          code: issued.code,
          expiresMinutes: 10,
        });
      } catch (emailErr) {
        await ctx.store.invalidateActive(normalizedEmail, 'email_verification', new Date().toISOString()).catch(() => {});
        res.status(502).json({
          code: 'email_delivery_failed',
          error:
            emailErr instanceof Error
              ? `Resend could not send your 6-digit code: ${emailErr.message}`
              : 'Unable to deliver verification code.',
        });
        return;
      }
      const nowMs = Date.now();
      const refreshedToken = storePendingSignup(
        { ...pending, expiresAtMs: nowMs + 15 * 60_000 },
        nowMs,
      );
      setPendingSignupCookie(res, refreshedToken, 900);
      res.json({
        sent: true,
        expiresInSeconds: issued.expiresInSeconds,
        resendCooldownSeconds: issued.resendCooldownSeconds,
        emailProvider: 'resend',
      });
      return;
    }

    let user: User | null;
    try {
      user = await findAuthUserByEmail(ctx.admin, normalizedEmail);
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!user || Boolean(user.email_confirmed_at)) {
      res.json({ sent: true, expiresInSeconds: 600, resendCooldownSeconds: 60, emailProvider: 'resend' });
      return;
    }

    let issued;
    try {
      issued = await issueOtp(ctx.store, {
        email: normalizedEmail,
        userId: user.id,
        purpose: 'email_verification',
      });
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!issued.ok) {
      res.status(429).json({
        code: 'resend_cooldown',
        retryAfterSeconds: issued.retryAfterSeconds,
        error: `Please wait ${issued.retryAfterSeconds}s before requesting another code.`,
      });
      return;
    }

    try {
      const fullName =
        typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : undefined;
      await sendVerificationOtpEmail({
        to: normalizedEmail,
        fullName,
        code: issued.code,
        expiresMinutes: 10,
      });
    } catch (emailErr) {
      await ctx.store.invalidateActive(normalizedEmail, 'email_verification', new Date().toISOString()).catch(() => {});
      res.status(502).json({
        code: 'email_delivery_failed',
        error: emailErr instanceof Error ? `Resend could not send your 6-digit code: ${emailErr.message}` : 'Unable to deliver verification code.',
      });
      return;
    }

    res.json({
      sent: true,
      expiresInSeconds: issued.expiresInSeconds,
      resendCooldownSeconds: issued.resendCooldownSeconds,
      emailProvider: 'resend',
    });
  });

  app.post('/api/auth/verify-otp', authLimiter, async (req, res) => {
    const ctx = getOtpContext(res);
    if (!ctx) return;
    const parsed = VerifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'invalid_otp', error: 'Enter the 6-digit verification code from your email.' });
      return;
    }
    const normalizedEmail = normalizeEmail(parsed.data.email);
    const cookies = parseCookies(req);

    // Fail fast if this is a pending signup whose staged registration already expired
    const pendingBeforeVerify = getPendingSignup(normalizedEmail, cookies[PENDING_SIGNUP_COOKIE_NAME]);

    let result;
    try {
      result = await verifyOtp(ctx.store, {
        email: normalizedEmail,
        purpose: 'email_verification',
        code: parsed.data.code,
      });
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!result.ok) {
      if (result.reason === 'expired') {
        res.status(400).json({
          code: 'expired_verification',
          error: 'This verification code has expired. Request a new 6-digit code.',
        });
        return;
      }
      if (result.reason === 'too_many_attempts') {
        res.status(429).json({
          code: 'too_many_attempts',
          remainingAttempts: 0,
          error: 'Maximum verification attempts reached. Request a new 6-digit code.',
        });
        return;
      }
      if (result.reason === 'not_found') {
        res.status(400).json({
          code: 'invalid_otp',
          error: 'No active verification code was found. Request a new 6-digit code.',
        });
        return;
      }
      res.status(400).json({
        code: 'invalid_otp',
        remainingAttempts: result.remainingAttempts,
        error: `Incorrect verification code. ${result.remainingAttempts} ${result.remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining.`,
      });
      return;
    }

    try {
      // Branch A: New OTP-first signup — account does NOT exist until now!
      if (!result.record.userId) {
        if (!pendingBeforeVerify) {
          clearPendingSignupCookie(res);
          res.status(410).json({
            code: 'expired_verification',
            error: 'Your pending registration expired. Please submit the signup form again to receive a new code.',
          });
          return;
        }

        const raceExisting = await findAuthUserByEmail(ctx.admin, normalizedEmail);
        if (raceExisting && Boolean(raceExisting.email_confirmed_at)) {
          deletePendingSignup(normalizedEmail);
          clearPendingSignupCookie(res);
          res.status(409).json({
            code: 'email_in_use',
            error: 'An account is already registered with this email address.',
          });
          return;
        }

        let verifiedUser: User;
        if (raceExisting) {
          const { data: updated, error: updErr } = await ctx.admin.auth.admin.updateUserById(raceExisting.id, {
            email_confirm: true,
          });
          if (updErr || !updated?.user) {
            res.status(500).json({ code: 'unexpected', error: updErr?.message || 'Unable to activate account.' });
            return;
          }
          verifiedUser = updated.user;
        } else {
          const { data: createdData, error: createErr } = await ctx.admin.auth.admin.createUser({
            email: normalizedEmail,
            password: pendingBeforeVerify.password,
            email_confirm: true,
            user_metadata: { full_name: pendingBeforeVerify.fullName },
          });
          if (createErr || !createdData?.user) {
            const mapped = mapSupabaseAuthFailure(createErr);
            res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
            return;
          }
          verifiedUser = createdData.user;
        }

        // Persist user profile ONLY after email OTP verification succeeded
        const displayName = pendingBeforeVerify.fullName.trim().slice(0, 120) || normalizedEmail.split('@')[0];
        await ctx.admin.from('profiles').upsert(
          {
            id: verifiedUser.id,
            email: normalizedEmail,
            display_name: displayName,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' },
        );

        // Link OTP record to newly created user for audit trail (best-effort)
        await ctx.admin
          .from('email_verification_otps')
          .update({ user_id: verifiedUser.id })
          .eq('id', result.record.id);

        deletePendingSignup(normalizedEmail);
        clearPendingSignupCookie(res);

        logSecurityEvent({
          event: 'signup_verified_and_created',
          outcome: 'success',
          actor: verifiedUser.id,
        });

        res.status(201).json({
          verified: true,
          accountCreated: true,
          user: serializeAuthUser(verifiedUser),
          message: 'Your email has been verified and your account has been created.',
        });
        return;
      }

      // Branch B: Legacy unverified user created prior to OTP-first signup
      const userId = result.record.userId;
      const { data: updated, error: updErr } = await ctx.admin.auth.admin.updateUserById(userId, {
        email_confirm: true,
      });
      if (updErr || !updated?.user) {
        res.status(500).json({ code: 'unexpected', error: updErr?.message || 'Unable to activate account.' });
        return;
      }

      const displayName =
        (typeof updated.user.user_metadata?.full_name === 'string' && updated.user.user_metadata.full_name.trim()) ||
        normalizedEmail.split('@')[0];
      await ctx.admin.from('profiles').upsert(
        {
          id: updated.user.id,
          email: normalizedEmail,
          display_name: displayName.slice(0, 120),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' },
      );

      deletePendingSignup(normalizedEmail);
      clearPendingSignupCookie(res);

      logSecurityEvent({
        event: 'legacy_signup_verified',
        outcome: 'success',
        actor: updated.user.id,
      });

      res.json({
        verified: true,
        user: serializeAuthUser(updated.user),
        message: 'Your email has been verified and your account is now active.',
      });
    } catch (err) {
      handleOtpStoreError(res, err);
    }
  });

  app.post('/api/auth/verify-reset-otp', authLimiter, async (req, res) => {
    const ctx = getOtpContext(res);
    if (!ctx) return;
    const parsed = VerifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'invalid_otp', error: 'Enter the 6-digit password reset code from your email.' });
      return;
    }
    const normalizedEmail = normalizeEmail(parsed.data.email);
    let result;
    try {
      result = await verifyOtp(ctx.store, {
        email: normalizedEmail,
        purpose: 'password_reset',
        code: parsed.data.code,
      });
    } catch (err) {
      handleOtpStoreError(res, err);
      return;
    }

    if (!result.ok) {
      if (result.reason === 'expired') {
        res.status(400).json({
          code: 'expired_verification',
          error: 'This reset code has expired. Request a new 6-digit code.',
        });
        return;
      }
      if (result.reason === 'too_many_attempts') {
        res.status(429).json({
          code: 'too_many_attempts',
          remainingAttempts: 0,
          error: 'Maximum verification attempts reached. Request a new 6-digit reset code.',
        });
        return;
      }
      if (result.reason === 'not_found') {
        res.status(400).json({
          code: 'invalid_otp',
          error: 'No active reset code was found. Request a new 6-digit code.',
        });
        return;
      }
      res.status(400).json({
        code: 'invalid_otp',
        remainingAttempts: result.remainingAttempts,
        error: `Incorrect reset code. ${result.remainingAttempts} ${result.remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining.`,
      });
      return;
    }

    res.json({
      verified: true,
      resetGrant: result.resetGrant,
      expiresInSeconds: result.resetExpiresInSeconds,
    });
  });

  app.post('/api/auth/reset-password', authLimiter, async (req, res) => {
    const ctx = getOtpContext(res);
    if (!ctx) return;
    const parsed = ResetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'invalid_reset_link',
        error: parsed.error.issues[0]?.message || 'Verify your 6-digit reset code before choosing a new password.',
      });
      return;
    }
    try {
      const grantResult = await consumeResetGrant(ctx.store, {
        email: parsed.data.email,
        resetGrant: parsed.data.resetGrant,
      });
      if (!grantResult.ok) {
        res.status(400).json({
          code: 'invalid_reset_link',
          error: grantResult.reason === 'expired'
            ? 'Your reset authorization has expired. Request a new 6-digit code.'
            : 'Invalid or already used password reset authorization. Start again.',
        });
        return;
      }
      const { error: updErr } = await ctx.admin.auth.admin.updateUserById(grantResult.userId, {
        password: parsed.data.newPassword,
      });
      if (updErr) {
        const mapped = mapSupabaseAuthFailure(updErr);
        res.status(mapped.status).json({ code: mapped.code, error: mapped.message });
        return;
      }
      res.json({ updated: true, message: 'Password updated successfully.' });
    } catch (err) {
      handleOtpStoreError(res, err);
    }
  });

  app.post('/api/db/profile/sync', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = req.userClient!;
    const displayName =
      (typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()) ||
      user.email?.split('@')[0] ||
      'Retail360 User';
    const { error } = await db.from('profiles').upsert(
      {
        id: user.id,
        email: user.email || '',
        display_name: displayName.slice(0, 120),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ synced: true });
  }));

  app.get('/api/db/tenants/mine', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const db = req.userClient!;
    const userId = req.authUser!.id;
    const { data, error } = await db
      .from('tenants')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(25);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    const { data: myMemberships } = await db
      .from('tenant_members')
      .select('tenant_id, role, branch_ids, status')
      .eq('user_id', userId);
    const membershipMap = new Map<string, { role: string; branchIds: string[]; status: string }>();
    for (const m of (myMemberships || []) as Record<string, unknown>[]) {
      membershipMap.set(String(m.tenant_id), {
        role: String(m.role || 'cashier'),
        branchIds: Array.isArray(m.branch_ids) ? (m.branch_ids as string[]) : [],
        status: String(m.status || 'active'),
      });
    }

    const mustChangeMeta = Boolean(req.authUser!.user_metadata?.must_change_password);
    const enriched = (data || [])
      .filter((t) => {
        const isOwner = String(t.owner_uid) === userId;
        if (isOwner) return true;
        const mem = membershipMap.get(String(t.id));
        return Boolean(mem && mem.status === 'active');
      })
      .map((t) => {
        const isOwner = String(t.owner_uid) === userId;
        const mem = membershipMap.get(String(t.id));
        return {
          ...mapTenant(t),
          myRole: isOwner ? 'owner' : (mem?.role || 'cashier'),
          myBranchIds: isOwner ? [] : (mem?.branchIds || []),
          mustChangePassword: mustChangeMeta,
        };
      });

    res.json({ tenants: enriched });
  }));

  app.post('/api/db/tenants', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = CreateTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid business details.' });
      return;
    }
    const user = req.authUser!;
    const db = req.userClient!;
    const admin = createAdminClient();
    const tenantId = makeSafeId('biz');
    const branchId = makeSafeId('br');
    const now = new Date().toISOString();
    const industry = parsed.data.industry as IndustryType;
    const branchCode =
      parsed.data.initialBranchCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24) || 'HQ-001';

    const { data: tenantRow, error: tenantErr } = await db
      .from('tenants')
      .insert({
        id: tenantId,
        name: parsed.data.name,
        industry,
        currency: 'KES',
        timezone: 'Africa/Nairobi',
        kra_pin: parsed.data.kraPin?.trim() || null,
        tax_rate_percent: parsed.data.taxRatePercent,
        status: 'active',
        subscription_tier: parsed.data.subscriptionTier,
        modules: INDUSTRY_DEFAULT_MODULES[industry] || [],
        owner_uid: user.id,
        owner_email: user.email || '',
        created_at: now,
        updated_at: now,
      })
      .select('*')
      .single();

    if (tenantErr || !tenantRow) {
      res.status(500).json({ error: tenantErr?.message || 'Unable to create business record.' });
      return;
    }

    const { data: branchRow, error: branchErr } = await db
      .from('branches')
      .insert({
        id: branchId,
        tenant_id: tenantId,
        name: parsed.data.initialBranchName,
        code: branchCode,
        city: parsed.data.initialBranchCity,
        status: 'active',
      })
      .select('*')
      .single();

    if (branchErr || !branchRow) {
      if (admin) await admin.from('tenants').delete().eq('id', tenantId);
      res.status(500).json({ error: branchErr?.message || 'Unable to create initial branch.' });
      return;
    }

    const displayName =
      (typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()) ||
      user.email?.split('@')[0] ||
      'Business Owner';

    const { error: memberErr } = await db.from('tenant_members').insert({
      tenant_id: tenantId,
      user_id: user.id,
      email: user.email || '',
      display_name: displayName.slice(0, 120),
      role: 'owner',
      branch_ids: [branchId],
      status: 'active',
    });

    if (memberErr) {
      if (admin) await admin.from('tenants').delete().eq('id', tenantId);
      res.status(500).json({ error: 'Unable to initialize business owner membership.' });
      return;
    }

    await writeAudit(db, user, tenantId, {
      actorRole: 'owner',
      action: 'BUSINESS_REGISTERED',
      resourceType: 'tenant',
      resourceId: tenantId,
      branchId,
      summary: `Registered ${parsed.data.name} (${industry}) with initial branch ${parsed.data.initialBranchName}.`,
    });

    res.status(201).json({
      tenant: mapTenant(tenantRow),
      branch: mapBranch(branchRow),
    });
  }));

  app.get('/api/db/tenants/:tenantId/workspace', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId);
    if (!access) return;
    const db = req.userClient!;
    const userId = req.authUser!.id;
    const canViewCosts = hasPermission(access.role, 'products.view_cost');
    const canViewExpenses = hasPermission(access.role, 'expenses.view');
    const canViewAudit = hasPermission(access.role, 'audit.view');
    const canViewSuppliers = hasPermission(access.role, 'suppliers.view');

    const { data: myMember } = await db
      .from('tenant_members')
      .select('branch_ids')
      .eq('tenant_id', tenantId)
      .eq('user_id', userId)
      .maybeSingle();
    const myBranchIds = Array.isArray(myMember?.branch_ids) ? (myMember.branch_ids as string[]) : [];

    const queryTable = async (table: string, orderByCreated: boolean, cols = '*') => {
      let q = db.from(table).select(cols).eq('tenant_id', tenantId).limit(100);
      if (orderByCreated) q = q.order('created_at', { ascending: false });
      const { data, error } = await q;
      if (error) throw error;
      return (data || []) as unknown as Record<string, unknown>[];
    };

    const queryStaffSafe = async (): Promise<Record<string, unknown>[]> => {
      const extCols =
        'id,tenant_id,user_id,employee_code,full_name,email,phone,role,branch_id,rfid_enabled,max_discount_pct,max_refund_cents,custom_permissions,account_status,must_change_password,invite_expires_at,last_login_at,active,created_at,updated_at';
      const first = await db.from('staff').select(extCols).eq('tenant_id', tenantId).limit(100);
      if (!first.error) return (first.data || []) as unknown as Record<string, unknown>[];
      // Backward-compatible fallback if migration 004_cashier_management.sql hasn't been executed yet
      const legacy = await db
        .from('staff')
        .select('id,tenant_id,employee_code,full_name,role,branch_id,rfid_enabled,max_discount_pct,max_refund_cents,active,created_at,updated_at')
        .eq('tenant_id', tenantId)
        .limit(100);
      if (legacy.error) throw legacy.error;
      return (legacy.data || []) as unknown as Record<string, unknown>[];
    };

    const queryActivitySafe = async (): Promise<Record<string, unknown>[]> => {
      const resAct = await db
        .from('cashier_activity_logs')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(80);
      if (resAct.error) return [];
      return (resAct.data || []) as unknown as Record<string, unknown>[];
    };

    try {
      const [
        branches,
        members,
        staff,
        terminals,
        products,
        customers,
        suppliers,
        sales,
        refunds,
        expenses,
        shifts,
        overrides,
        auditLogs,
        stockMovements,
        cashierActivity,
      ] = await Promise.all([
        queryTable('branches', false),
        access.role === 'cashier' ? Promise.resolve([]) : queryTable('tenant_members', false),
        queryStaffSafe(),
        queryTable(
          'terminals',
          false,
          'id,tenant_id,branch_id,device_code,name,platform,status,last_sync_at_iso,registered_by,created_at,updated_at',
        ),
        queryTable('products', false),
        queryTable('customers', false),
        canViewSuppliers ? queryTable('suppliers', false) : Promise.resolve([]),
        queryTable('sales', true),
        queryTable('refunds', true),
        canViewExpenses ? queryTable('expenses', true) : Promise.resolve([]),
        queryTable('shifts', true),
        queryTable('manager_overrides', true),
        canViewAudit ? queryTable('audit_logs', true) : Promise.resolve([]),
        queryTable('stock_movements', true),
        queryActivitySafe(),
      ]);

      const mappedStaff = staff.map(mapStaff) as Array<{
        id: string;
        userId?: string;
        branchId: string;
        email?: string;
        phone?: string;
        mustChangePassword?: boolean;
      } & Record<string, unknown>>;

      const scoped = scopeWorkspaceForRole(
        {
          branches: branches.map(mapBranch) as Array<{ id: string } & Record<string, unknown>>,
          staff: mappedStaff,
          products: products.map(mapProduct) as Array<{ branchId: string; costPriceCents: number } & Record<string, unknown>>,
          sales: sales.map((r) => ({ ...mapSale(r), createdBy: String(r.created_by || '') })) as Array<{ branchId: string; cashierStaffId: string; createdBy: string } & Record<string, unknown>>,
          refunds: refunds.map((r) => ({ ...mapRefund(r), createdBy: String(r.created_by || '') })) as Array<{ branchId: string; requestedByStaffId: string; createdBy: string } & Record<string, unknown>>,
          shifts: shifts.map(mapShift) as Array<{ branchId: string; staffId: string } & Record<string, unknown>>,
          overrides: overrides.map((r) => ({ ...mapOverride(r), createdBy: String(r.created_by || '') })) as Array<{ branchId: string; requestedByStaffId: string; createdBy: string } & Record<string, unknown>>,
          customers: customers.map(mapCustomer) as Array<{ branchId: string; email?: string; phone?: string } & Record<string, unknown>>,
          stockMovements: stockMovements.map(mapStockMovement) as Array<{ branchId: string; unitCostCents: number } & Record<string, unknown>>,
        },
        {
          role: access.role,
          userId,
          branchIds: myBranchIds,
          canViewCosts,
        },
      );

      const myStaff = mappedStaff.find((s) => s.userId === userId);
      const mustChangePassword = Boolean(
        req.authUser!.user_metadata?.must_change_password || myStaff?.mustChangePassword,
      );

      res.json({
        myRole: access.role,
        myBranchIds,
        myStaffId: myStaff?.id || null,
        mustChangePassword,
        branches: scoped.branches,
        members: members.map(mapMember),
        staff: scoped.staff,
        terminals: terminals.map(mapTerminal),
        products: scoped.products,
        customers: scoped.customers,
        suppliers: suppliers.map(mapSupplier),
        sales: scoped.sales,
        refunds: scoped.refunds,
        expenses: expenses.map(mapExpense),
        shifts: scoped.shifts,
        overrides: scoped.overrides,
        auditLogs: auditLogs.map(mapAudit),
        stockMovements: scoped.stockMovements,
        cashierActivity: cashierActivity
          .filter((a) => access.role !== 'cashier' || String(a.actor_uid) === userId || (myStaff && String(a.staff_id) === myStaff.id))
          .map((r) => ({
            id: r.id,
            tenantId: r.tenant_id,
            branchId: r.branch_id,
            staffId: r.staff_id || undefined,
            actorUid: r.actor_uid || undefined,
            actorName: r.actor_name || '',
            actorRole: r.actor_role || '',
            eventType: r.event_type,
            referenceId: r.reference_id || undefined,
            amountCents: Number(r.amount_cents ?? 0),
            summary: r.summary || '',
            createdAt: r.created_at,
          })),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load workspace.' });
    }
  }));

  app.post('/api/db/tenants/:tenantId/audit', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId);
    if (!access) return;
    const db = req.userClient!;
    const user = req.authUser!;
    const schema = z.object({
      action: z.string().min(1).max(100),
      resourceType: z.string().min(1).max(64),
      resourceId: z.string().max(128).optional(),
      branchId: z.string().max(128).optional(),
      summary: z.string().min(1).max(300),
      severity: z.enum(['info', 'warning', 'critical']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid audit payload.' });
      return;
    }
    // Derive actorRole strictly on the server from verified membership
    await writeAudit(db, user, tenantId, {
      ...parsed.data,
      actorRole: access.role,
    });
    res.status(201).json({ recorded: true });
  }));

  app.post('/api/db/tenants/:tenantId/branches', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'branches.manage');
    if (!access) return;
    const parsed = BranchCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid branch details.' });
      return;
    }
    const db = req.userClient!;
    const id = makeSafeId('br');
    const code = parsed.data.code.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    const { data, error } = await db
      .from('branches')
      .insert({
        id,
        tenant_id: tenantId,
        name: parsed.data.name,
        code,
        city: parsed.data.city,
        location: parsed.data.location?.trim() || null,
        phone: parsed.data.phone?.trim() || null,
        status: 'active',
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to create branch.' });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'BRANCH_CREATED',
      resourceType: 'branch',
      resourceId: id,
      branchId: id,
      summary: `Created branch ${parsed.data.name} (${code}) in ${parsed.data.city}.`,
    });
    res.status(201).json({ branch: mapBranch(data) });
  }));

  app.post('/api/db/tenants/:tenantId/staff', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'employees.manage');
    if (!access) return;
    const parsed = StaffCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid staff details.' });
      return;
    }
    if (parsed.data.role === 'owner' && access.role !== 'owner') {
      res.status(403).json({ error: 'Only the business owner can register an owner staff profile.' });
      return;
    }
    const db = req.userClient!;
    const id = makeSafeId('emp');
    const { salt, hash } = hashPinScrypt(parsed.data.pin);
    const employeeCode = parsed.data.employeeCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    const { data, error } = await db
      .from('staff')
      .insert({
        id,
        tenant_id: tenantId,
        employee_code: employeeCode,
        full_name: parsed.data.fullName,
        role: parsed.data.role,
        branch_id: parsed.data.branchId,
        pin_salt: salt,
        pin_hash: hash,
        rfid_enabled: parsed.data.rfidEnabled,
        max_discount_pct: parsed.data.maxDiscountPct,
        max_refund_cents: Math.round(parsed.data.maxRefundCents),
        active: true,
      })
      .select('id,tenant_id,employee_code,full_name,role,branch_id,rfid_enabled,max_discount_pct,max_refund_cents,active,created_at,updated_at')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to register employee.' });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'EMPLOYEE_REGISTERED',
      resourceType: 'staff',
      resourceId: id,
      branchId: parsed.data.branchId,
      summary: `Registered employee ${parsed.data.fullName} (${employeeCode}) as ${parsed.data.role}.`,
    });
    res.status(201).json({ staff: mapStaff(data) });
  }));

  app.post('/api/db/tenants/:tenantId/staff/verify-pin', authLimiter, requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId);
    if (!access) return;
    const schema = z.object({
      staffId: z.string().min(1).max(128),
      pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ valid: false, error: parsed.error.issues[0]?.message || 'Invalid PIN format.' });
      return;
    }
    const lockKey = `pin:${tenantId}:${parsed.data.staffId}`;
    const lock = checkLockout(lockKey);
    if (lock.locked) {
      res.status(429).json({
        valid: false,
        error: `PIN temporarily locked after repeated failed attempts. Retry in ${lock.retryAfterSeconds}s.`,
      });
      return;
    }
    // Use admin client if available so column-level REVOKE on pin_salt/pin_hash never breaks server-side verification
    const db = createAdminClient() || req.userClient!;
    const { data: staffRow, error } = await db
      .from('staff')
      .select('id, role, active, pin_salt, pin_hash')
      .eq('tenant_id', tenantId)
      .eq('id', parsed.data.staffId)
      .maybeSingle();

    if (error || !staffRow || !staffRow.active) {
      res.status(404).json({ valid: false, error: 'Active employee profile not found.' });
      return;
    }

    const valid = verifySecretScrypt(parsed.data.pin, String(staffRow.pin_salt), String(staffRow.pin_hash));
    if (!valid) {
      const lockedNow = recordLockoutFailure(lockKey, 5, 5 * 60_000);
      logSecurityEvent({
        event: lockedNow ? 'pin_lockout_triggered' : 'pin_verify_failed',
        outcome: lockedNow ? 'alert' : 'failure',
        actor: req.authUser?.id,
        tenantId,
        detail: `staffId=${parsed.data.staffId}`,
      });
      res.json({ valid: false });
      return;
    }

    clearLockout(lockKey);
    res.json({ valid: true, role: staffRow.role });
  }));

  app.post('/api/db/tenants/:tenantId/terminals', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'terminals.manage');
    if (!access) return;
    const parsed = TerminalCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid terminal details.' });
      return;
    }
    const db = req.userClient!;
    const id = makeSafeId('term');
    const rawToken = `r360_term_${crypto.randomBytes(24).toString('base64url')}`;
    const credentialHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const provisioningTokenPreview = `${rawToken.slice(0, 14)}…${rawToken.slice(-4)}`;
    const deviceCode = parsed.data.deviceCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);

    const { data, error } = await db
      .from('terminals')
      .insert({
        id,
        tenant_id: tenantId,
        branch_id: parsed.data.branchId,
        device_code: deviceCode,
        name: parsed.data.name,
        platform: parsed.data.platform,
        credential_hash: credentialHash,
        status: 'active',
        last_sync_at_iso: new Date().toISOString(),
        registered_by: req.authUser!.id,
      })
      .select('id,tenant_id,branch_id,device_code,name,platform,status,last_sync_at_iso,registered_by,created_at,updated_at')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to register terminal.' });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'TERMINAL_REGISTERED',
      resourceType: 'terminal',
      resourceId: id,
      branchId: parsed.data.branchId,
      summary: `Registered POS terminal ${parsed.data.name} (${deviceCode}).`,
    });
    res.status(201).json({ terminal: mapTerminal(data), provisioningTokenPreview });
  }));

  app.patch('/api/db/tenants/:tenantId/terminals/:terminalId', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const { tenantId, terminalId } = req.params;
    const access = await authorizeTenant(req, res, tenantId, 'terminals.manage');
    if (!access) return;
    const parsed = z.object({ status: z.enum(['active', 'revoked']) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid terminal status.' });
      return;
    }
    const db = req.userClient!;
    const { error } = await db
      .from('terminals')
      .update({ status: parsed.data.status, updated_at: new Date().toISOString() })
      .eq('tenant_id', tenantId)
      .eq('id', terminalId);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: parsed.data.status === 'revoked' ? 'TERMINAL_REVOKED' : 'TERMINAL_REACTIVATED',
      resourceType: 'terminal',
      resourceId: terminalId,
      summary: `POS terminal ${terminalId} marked ${parsed.data.status}.`,
      severity: parsed.data.status === 'revoked' ? 'warning' : 'info',
    });
    res.json({ updated: true });
  }));

  app.post('/api/db/tenants/:tenantId/products', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'products.manage');
    if (!access) return;
    const parsed = ProductCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid product details.' });
      return;
    }
    const db = req.userClient!;
    const id = makeSafeId('prod');
    const { data, error } = await db
      .from('products')
      .insert({
        id,
        tenant_id: tenantId,
        branch_id: parsed.data.branchId,
        sku: parsed.data.sku,
        barcode: parsed.data.barcode?.trim() || null,
        name: parsed.data.name,
        category: parsed.data.category,
        unit_price_cents: parsed.data.unitPriceCents,
        cost_price_cents: parsed.data.costPriceCents,
        tax_rate_pct: parsed.data.taxRatePct,
        unit: parsed.data.unit,
        stock_qty: parsed.data.stockQty,
        low_stock_threshold: parsed.data.lowStockThreshold,
        batch_number: parsed.data.batchNumber?.trim() || null,
        expiry_date: parsed.data.expiryDate?.trim() || null,
        version: 1,
        active: true,
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to create product.' });
      return;
    }
    if (parsed.data.stockQty !== 0) {
      await db.from('stock_movements').insert({
        id: makeSafeId('mov'),
        tenant_id: tenantId,
        product_id: id,
        branch_id: parsed.data.branchId,
        type: 'purchase_receipt',
        quantity_delta: parsed.data.stockQty,
        unit_cost_cents: parsed.data.costPriceCents,
        reference_id: id,
        reason: `Opening stock balance for ${parsed.data.sku}`,
        performed_by: req.authUser!.id,
      });
    }
    res.status(201).json({ product: mapProduct(data) });
  }));

  app.patch('/api/db/tenants/:tenantId/products/:productId', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const { tenantId, productId } = req.params;
    const access = await authorizeTenant(req, res, tenantId, 'products.manage');
    if (!access) return;
    const parsed = ProductUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid product update.' });
      return;
    }
    const db = req.userClient!;
    const { data: existing, error: fetchErr } = await db
      .from('products')
      .select('version, branch_id')
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .single();
    if (fetchErr || !existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const { error } = await db
      .from('products')
      .update({
        name: parsed.data.name,
        category: parsed.data.category,
        sku: parsed.data.sku,
        barcode: parsed.data.barcode?.trim() || null,
        unit_price_cents: parsed.data.unitPriceCents,
        cost_price_cents: parsed.data.costPriceCents,
        tax_rate_pct: parsed.data.taxRatePct,
        unit: parsed.data.unit,
        low_stock_threshold: parsed.data.lowStockThreshold,
        batch_number: parsed.data.batchNumber?.trim() || null,
        expiry_date: parsed.data.expiryDate?.trim() || null,
        version: Number(existing.version || 1) + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenantId)
      .eq('id', productId);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'PRODUCT_UPDATED',
      resourceType: 'product',
      resourceId: productId,
      branchId: String(existing.branch_id),
      summary: `Updated product ${parsed.data.name} (${parsed.data.sku}).`,
    });
    res.json({ updated: true });
  }));

  app.post('/api/db/tenants/:tenantId/products/:productId/adjust', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const { tenantId, productId } = req.params;
    const access = await authorizeTenant(req, res, tenantId, 'inventory.adjust');
    if (!access) return;
    const parsed = AdjustStockSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid stock adjustment.' });
      return;
    }
    const db = req.userClient!;
    const { data: prod, error: fetchErr } = await db
      .from('products')
      .select('stock_qty, version, branch_id, cost_price_cents')
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .single();
    if (fetchErr || !prod) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const nextStock = Number(prod.stock_qty) + parsed.data.quantityDelta;
    if (nextStock < 0) {
      res.status(409).json({
        error: `Adjustment would result in negative stock (${nextStock}). Current balance: ${prod.stock_qty}.`,
      });
      return;
    }
    const { data: updatedRows, error: updErr } = await db
      .from('products')
      .update({
        stock_qty: nextStock,
        version: Number(prod.version || 1) + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .eq('version', Number(prod.version || 1))
      .select('id');
    if (updErr) {
      res.status(500).json({ error: updErr.message });
      return;
    }
    if (!updatedRows || updatedRows.length === 0) {
      res.status(409).json({ error: 'Product stock was modified concurrently. Refresh and retry.' });
      return;
    }
    await db.from('stock_movements').insert({
      id: makeSafeId('mov'),
      tenant_id: tenantId,
      product_id: productId,
      branch_id: prod.branch_id,
      type: 'adjustment',
      quantity_delta: parsed.data.quantityDelta,
      unit_cost_cents: Number(prod.cost_price_cents || 0),
      reference_id: productId,
      reason: parsed.data.reason,
      performed_by: req.authUser!.id,
    });
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'STOCK_ADJUSTED',
      resourceType: 'product',
      resourceId: productId,
      branchId: String(prod.branch_id),
      summary: `Adjusted stock by ${parsed.data.quantityDelta}: ${parsed.data.reason}`,
      severity: Math.abs(parsed.data.quantityDelta) >= 50 ? 'warning' : 'info',
    });
    res.json({ adjusted: true, stockQty: nextStock });
  }));

  app.post('/api/db/tenants/:tenantId/products/:productId/archive', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const { tenantId, productId } = req.params;
    const access = await authorizeTenant(req, res, tenantId, 'products.manage');
    if (!access) return;
    const db = req.userClient!;
    const { data: prod, error: fetchErr } = await db
      .from('products')
      .select('name, sku, branch_id, version')
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .single();
    if (fetchErr || !prod) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const { error } = await db
      .from('products')
      .update({ active: false, version: Number(prod.version || 1) + 1, updated_at: new Date().toISOString() })
      .eq('tenant_id', tenantId)
      .eq('id', productId);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'PRODUCT_ARCHIVED',
      resourceType: 'product',
      resourceId: productId,
      branchId: String(prod.branch_id),
      summary: `Archived product ${prod.name} (${prod.sku}).`,
      severity: 'warning',
    });
    res.json({ archived: true });
  }));

  app.post('/api/db/tenants/:tenantId/products/:productId/receive', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const { tenantId, productId } = req.params;
    const access = await authorizeTenant(req, res, tenantId, 'inventory.adjust');
    if (!access) return;
    const parsed = ReceiveStockSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid goods receipt.' });
      return;
    }
    const db = req.userClient!;
    const { data: prod, error: fetchErr } = await db
      .from('products')
      .select('name, unit, stock_qty, branch_id, version')
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .single();
    if (fetchErr || !prod) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const { data: updatedRows, error: updErr } = await db
      .from('products')
      .update({
        stock_qty: Number(prod.stock_qty) + parsed.data.quantityReceived,
        cost_price_cents: parsed.data.unitCostCents,
        version: Number(prod.version || 1) + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .eq('version', Number(prod.version || 1))
      .select('id');
    if (updErr) {
      res.status(500).json({ error: updErr.message });
      return;
    }
    if (!updatedRows || updatedRows.length === 0) {
      res.status(409).json({ error: 'Product stock was modified concurrently. Refresh and retry.' });
      return;
    }
    const movId = makeSafeId('mov');
    await db.from('stock_movements').insert({
      id: movId,
      tenant_id: tenantId,
      product_id: productId,
      branch_id: prod.branch_id,
      type: 'purchase_receipt',
      quantity_delta: parsed.data.quantityReceived,
      unit_cost_cents: parsed.data.unitCostCents,
      reference_id: parsed.data.referenceNo.trim() || movId,
      reason: `PO receipt from ${parsed.data.supplierName}: ${parsed.data.quantityReceived} ${prod.unit}`.slice(0, 240),
      performed_by: req.authUser!.id,
    });
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'GOODS_RECEIVED',
      resourceType: 'stock_movement',
      resourceId: movId,
      branchId: String(prod.branch_id),
      summary: `Received ${parsed.data.quantityReceived} ${prod.unit} of ${prod.name} from ${parsed.data.supplierName}.`,
    });
    res.json({ received: true });
  }));

  app.post('/api/db/tenants/:tenantId/customers', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'customers.manage');
    if (!access) return;
    const parsed = CustomerCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid customer details.' });
      return;
    }
    const db = req.userClient!;
    const { data, error } = await db
      .from('customers')
      .insert({
        id: makeSafeId('cust'),
        tenant_id: tenantId,
        branch_id: parsed.data.branchId,
        name: parsed.data.name,
        phone: parsed.data.phone?.trim() || null,
        email: parsed.data.email?.trim() || null,
        credit_limit_cents: parsed.data.creditLimitCents,
        balance_cents: 0,
        loyalty_points: 0,
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to create customer.' });
      return;
    }
    res.status(201).json({ customer: mapCustomer(data) });
  }));

  app.post('/api/db/tenants/:tenantId/suppliers', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'suppliers.manage');
    if (!access) return;
    const parsed = SupplierCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid supplier details.' });
      return;
    }
    const db = req.userClient!;
    const { data, error } = await db
      .from('suppliers')
      .insert({
        id: makeSafeId('sup'),
        tenant_id: tenantId,
        name: parsed.data.name,
        contact_name: parsed.data.contactName?.trim() || null,
        phone: parsed.data.phone?.trim() || null,
        email: parsed.data.email?.trim() || null,
        kra_pin: parsed.data.kraPin?.trim() || null,
        payment_terms_days: parsed.data.paymentTermsDays,
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to create supplier.' });
      return;
    }
    res.status(201).json({ supplier: mapSupplier(data) });
  }));

  app.post('/api/db/tenants/:tenantId/expenses', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'expenses.manage');
    if (!access) return;
    const parsed = ExpenseCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense details.' });
      return;
    }
    const db = req.userClient!;
    const id = makeSafeId('exp');
    const { data, error } = await db
      .from('expenses')
      .insert({
        id,
        tenant_id: tenantId,
        branch_id: parsed.data.branchId,
        category: parsed.data.category,
        description: parsed.data.description,
        amount_cents: parsed.data.amountCents,
        payee: parsed.data.payee,
        reference: parsed.data.reference?.trim() || null,
        recorded_by: req.authUser!.id,
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to record expense.' });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'EXPENSE_RECORDED',
      resourceType: 'expense',
      resourceId: id,
      branchId: parsed.data.branchId,
      summary: `Recorded ${parsed.data.category} expense of KES ${(parsed.data.amountCents / 100).toFixed(2)} to ${parsed.data.payee}.`,
    });
    res.status(201).json({ expense: mapExpense(data) });
  }));

  app.post('/api/db/tenants/:tenantId/sales', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'sales.create');
    if (!access) return;
    const parsed = SaleCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid sale payload.' });
      return;
    }
    const s = parsed.data;
    if (s.discountCents > s.subtotalCents || s.totalCents !== s.subtotalCents - s.discountCents + s.taxCents) {
      res.status(400).json({ error: 'Sale totals failed server-side integrity check.' });
      return;
    }
    if (s.paymentMethod === 'cash') {
      if (s.cashTenderedCents < s.totalCents) {
        res.status(400).json({ error: 'Cash tendered is less than the sale total.' });
        return;
      }
      if (s.changeDueCents !== s.cashTenderedCents - s.totalCents) {
        res.status(400).json({ error: 'Change due does not match cash tendered minus total.' });
        return;
      }
    }
    const requiresPending =
      s.paymentMethod === 'mpesa_stk' ||
      s.paymentMethod === 'card' ||
      (s.paymentMethod === 'split' && s.cashTenderedCents < s.totalCents);
    const effectivePaymentStatus = requiresPending ? 'pending_verification' : s.paymentStatus;
    if (requiresPending && s.paymentStatus !== 'pending_verification') {
      res.status(400).json({ error: 'External tenders must remain pending verification until confirmed by the provider.' });
      return;
    }
    const db = req.userClient!;

    // Validate cashier override token if supplied
    let validOverrideRow: Record<string, unknown> | null = null;
    if (s.overrideId) {
      const { data: ovr } = await db
        .from('manager_overrides')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', s.overrideId)
        .maybeSingle();
      if (!ovr || ovr.decision !== 'approved' || ovr.used || isOverrideExpired(String(ovr.expires_at_iso || ''))) {
        res.status(403).json({ error: 'Referenced manager override is invalid, expired, or already used.' });
        return;
      }
      validOverrideRow = ovr as Record<string, unknown>;
    }

    // Re-read authoritative catalog prices & stock for every line item
    const productCache = new Map<string, Record<string, unknown>>();
    let serverSubtotalCents = 0;
    for (const line of s.items) {
      const productId = typeof line.productId === 'string' ? line.productId : '';
      const qty = typeof line.quantity === 'number' ? Math.round(line.quantity) : 0;
      const clientUnitPrice = typeof line.unitPriceCents === 'number' ? Math.round(line.unitPriceCents) : -1;
      if (!productId || qty <= 0 || clientUnitPrice < 0) {
        res.status(400).json({ error: 'Each line item requires a valid product, positive quantity, and non-negative price.' });
        return;
      }
      const { data: prod } = await db
        .from('products')
        .select('id, sku, active, stock_qty, version, unit_price_cents, cost_price_cents, tax_rate_pct')
        .eq('tenant_id', tenantId)
        .eq('id', productId)
        .maybeSingle();
      if (!prod || !prod.active) {
        res.status(400).json({ error: `Product ${productId} is unavailable or does not belong to this business.` });
        return;
      }
      if (Number(prod.stock_qty) < qty) {
        res.status(409).json({
          error: `Insufficient stock for ${String(prod.sku)} (available: ${prod.stock_qty}, requested: ${qty}).`,
        });
        return;
      }
      const catalogUnitPrice = Number(prod.unit_price_cents);
      if (clientUnitPrice !== catalogUnitPrice && !validOverrideRow) {
        logSecurityEvent({
          event: 'price_tamper_blocked',
          outcome: 'blocked',
          actor: req.authUser?.id,
          tenantId,
          detail: `sku=${prod.sku} client=${clientUnitPrice} catalog=${catalogUnitPrice}`,
        });
        res.status(403).json({
          error: `Unit price for ${String(prod.sku)} differs from catalog price without a valid manager override.`,
        });
        return;
      }
      serverSubtotalCents += clientUnitPrice * qty;
      productCache.set(productId, prod as Record<string, unknown>);
    }

    if (serverSubtotalCents !== s.subtotalCents) {
      res.status(400).json({ error: 'Sale subtotal does not match the sum of verified line items.' });
      return;
    }

    // Idempotency check (tenant-scoped)
    const { data: existingSale } = await db
      .from('sales')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('idempotency_key', s.idempotencyKey)
      .maybeSingle();
    if (existingSale) {
      res.status(200).json({ sale: mapSale(existingSale), deduplicated: true });
      return;
    }

    const id = s.saleId || makeSafeId('sale');
    const { data, error } = await db
      .from('sales')
      .insert({
        id,
        tenant_id: tenantId,
        receipt_no: s.receiptNo,
        branch_id: s.branchId,
        terminal_id: s.terminalId,
        cashier_staff_id: s.cashierStaffId,
        cashier_name: s.cashierName,
        customer_id: s.customerId || null,
        subtotal_cents: s.subtotalCents,
        discount_cents: s.discountCents,
        tax_cents: s.taxCents,
        total_cents: s.totalCents,
        payment_method: s.paymentMethod,
        payment_status: effectivePaymentStatus,
        cash_tendered_cents: s.cashTenderedCents,
        change_due_cents: s.changeDueCents,
        override_id: validOverrideRow ? String(validOverrideRow.id) : null,
        sync_status: s.syncStatus,
        idempotency_key: s.idempotencyKey,
        items: s.items,
        item_count: s.itemCount,
        created_by: req.authUser!.id,
      })
      .select('*')
      .single();

    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to record sale.' });
      return;
    }

    if (validOverrideRow) {
      await db
        .from('manager_overrides')
        .update({ used: true })
        .eq('tenant_id', tenantId)
        .eq('id', String(validOverrideRow.id));
    }

    for (const line of s.items) {
      const productId = typeof line.productId === 'string' ? line.productId : '';
      const qty = typeof line.quantity === 'number' ? Math.round(line.quantity) : 0;
      const prod = productCache.get(productId);
      if (!prod || qty <= 0) continue;

      const { data: deducted } = await db
        .from('products')
        .update({
          stock_qty: Number(prod.stock_qty) - qty,
          version: Number(prod.version || 1) + 1,
          updated_at: new Date().toISOString(),
        })
        .eq('tenant_id', tenantId)
        .eq('id', productId)
        .eq('version', Number(prod.version || 1))
        .gte('stock_qty', qty)
        .select('id');

      if (!deducted || deducted.length === 0) {
        logSecurityEvent({
          event: 'concurrent_stock_conflict',
          outcome: 'alert',
          actor: req.authUser?.id,
          tenantId,
          detail: `sale=${id} product=${productId}`,
        });
      }

      await db.from('stock_movements').insert({
        id: makeSafeId('mov'),
        tenant_id: tenantId,
        product_id: productId,
        branch_id: s.branchId,
        type: 'sale',
        quantity_delta: -qty,
        unit_cost_cents: Number(prod.cost_price_cents || 0),
        reference_id: id,
        reason: `POS sale ${s.receiptNo}`,
        performed_by: req.authUser!.id,
      });
    }

    await writeCashierActivity(db, {
      tenantId,
      branchId: s.branchId,
      staffId: s.cashierStaffId,
      actorUid: req.authUser!.id,
      actorName: s.cashierName,
      actorRole: access.role,
      eventType: 'sale_completed',
      referenceId: s.receiptNo,
      amountCents: s.totalCents,
      summary: `Completed ${s.paymentMethod.replace(/_/g, ' ')} sale ${s.receiptNo} (${s.itemCount} items).`,
      metadata: { paymentMethod: s.paymentMethod, discountCents: s.discountCents, taxCents: s.taxCents },
    });
    if (s.discountCents > 0) {
      await writeCashierActivity(db, {
        tenantId,
        branchId: s.branchId,
        staffId: s.cashierStaffId,
        actorUid: req.authUser!.id,
        actorName: s.cashierName,
        actorRole: access.role,
        eventType: 'discount_applied',
        referenceId: s.receiptNo,
        amountCents: s.discountCents,
        summary: `Applied discount on receipt ${s.receiptNo}.`,
      });
    }

    res.status(201).json({ sale: mapSale(data) });
  }));

  app.post('/api/db/tenants/:tenantId/overrides', authLimiter, requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId);
    if (!access) return;
    const parsed = OverrideCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid override record.' });
      return;
    }
    const lockKey = `pin:${tenantId}:${parsed.data.managerStaffId}`;
    const lock = checkLockout(lockKey);
    if (lock.locked) {
      res.status(429).json({
        error: `Manager PIN temporarily locked after repeated failures. Retry in ${lock.retryAfterSeconds}s.`,
      });
      return;
    }
    const db = req.userClient!;
    const adminOrUser = createAdminClient() || db;
    const { data: mgr, error: mgrErr } = await adminOrUser
      .from('staff')
      .select('id, full_name, role, active, pin_salt, pin_hash, max_refund_cents, max_discount_pct')
      .eq('tenant_id', tenantId)
      .eq('id', parsed.data.managerStaffId)
      .maybeSingle();

    if (mgrErr || !mgr || !mgr.active) {
      res.status(404).json({ error: 'Active approving manager profile not found.' });
      return;
    }
    const mgrRoleRaw = String(mgr.role || '');
    if (!isTenantRole(mgrRoleRaw) || !canApproveOverride(mgrRoleRaw)) {
      res.status(403).json({ error: 'Selected employee role is not authorized to approve overrides.' });
      return;
    }
    const pinValid = verifySecretScrypt(parsed.data.managerPin, String(mgr.pin_salt), String(mgr.pin_hash));
    if (!pinValid) {
      recordLockoutFailure(lockKey, 5, 5 * 60_000);
      logSecurityEvent({
        event: 'override_pin_failed',
        outcome: 'alert',
        actor: req.authUser?.id,
        tenantId,
        detail: `manager=${mgr.id} action=${parsed.data.actionType}`,
      });
      res.status(401).json({ error: 'Invalid manager PIN. Override was not authorized.' });
      return;
    }
    clearLockout(lockKey);

    let effectiveDecision = parsed.data.decision;
    let effectiveReason = parsed.data.reason;
    if (effectiveDecision === 'approved') {
      const limitCheck = canManagerApproveLimit(
        mgrRoleRaw,
        Number(mgr.max_refund_cents ?? 0),
        Number(mgr.max_discount_pct ?? 0),
        parsed.data.actionType as OverrideActionType,
        parsed.data.amountCents,
        parsed.data.discountPct ?? 0,
      );
      if (!limitCheck.allowed) {
        effectiveDecision = 'rejected';
        effectiveReason = limitCheck.reason || 'Approver limit exceeded.';
      }
    }

    const id = makeSafeId('ovr');
    const expiresAtIso = new Date(Date.now() + parsed.data.ttlMinutes * 60_000).toISOString();
    const { data, error } = await db
      .from('manager_overrides')
      .insert({
        id,
        tenant_id: tenantId,
        branch_id: parsed.data.branchId,
        terminal_id: parsed.data.terminalId,
        action_type: parsed.data.actionType,
        requested_by_staff_id: parsed.data.requestedByStaffId,
        requested_by_name: parsed.data.requestedByName,
        manager_staff_id: String(mgr.id),
        manager_name: String(mgr.full_name),
        decision: effectiveDecision,
        reason: effectiveReason,
        amount_cents: parsed.data.amountCents,
        target_ref: parsed.data.targetRef || null,
        expires_at_iso: expiresAtIso,
        used: false,
        created_by: req.authUser!.id,
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to record override.' });
      return;
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: mgrRoleRaw,
      action: effectiveDecision === 'approved' ? 'OVERRIDE_APPROVED' : 'OVERRIDE_REJECTED',
      resourceType: 'manager_override',
      resourceId: id,
      branchId: parsed.data.branchId,
      summary: `${String(mgr.full_name)} ${effectiveDecision} ${parsed.data.actionType} requested by ${parsed.data.requestedByName}.`,
      severity: effectiveDecision === 'rejected' ? 'warning' : 'info',
    });
    if (effectiveDecision !== parsed.data.decision) {
      res.status(403).json({ error: effectiveReason, override: mapOverride(data) });
      return;
    }
    if (parsed.data.actionType === 'drawer_open' && effectiveDecision === 'approved') {
      await writeCashierActivity(db, {
        tenantId,
        branchId: parsed.data.branchId,
        staffId: parsed.data.requestedByStaffId,
        actorUid: req.authUser!.id,
        actorName: parsed.data.requestedByName,
        actorRole: access.role,
        eventType: 'drawer_opened',
        referenceId: id,
        summary: `Authorized manual cash drawer open (${effectiveReason}). Approved by ${String(mgr.full_name)}.`,
      });
    }
    res.status(201).json({ override: mapOverride(data) });
  }));

  app.post('/api/db/tenants/:tenantId/refunds', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId);
    if (!access) return;
    const parsed = RefundCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid refund payload.' });
      return;
    }
    const db = req.userClient!;
    const canApproveDirectly = hasPermission(access.role, 'refunds.approve');

    let overrideRow: Record<string, unknown> | null = null;
    if (parsed.data.overrideId) {
      const { data: ovr } = await db
        .from('manager_overrides')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', parsed.data.overrideId)
        .maybeSingle();
      if (
        !ovr ||
        ovr.decision !== 'approved' ||
        ovr.used ||
        ovr.action_type !== 'refund' ||
        Number(ovr.amount_cents) < parsed.data.amountCents ||
        isOverrideExpired(String(ovr.expires_at_iso || ''))
      ) {
        res.status(403).json({ error: 'Valid, unexpired single-use manager refund override is required.' });
        return;
      }
      overrideRow = ovr as Record<string, unknown>;
    } else if (!canApproveDirectly) {
      res.status(403).json({ error: 'Manager approval override is required to issue this refund.' });
      return;
    }

    // Verify sale belongs to tenant and cumulative refunds do not exceed original sale total
    const { data: saleRow, error: saleErr } = await db
      .from('sales')
      .select('id, total_cents, receipt_no')
      .eq('tenant_id', tenantId)
      .eq('id', parsed.data.saleId)
      .maybeSingle();
    if (saleErr || !saleRow) {
      res.status(404).json({ error: 'Original sale record was not found in this business.' });
      return;
    }
    const { data: priorRefunds } = await db
      .from('refunds')
      .select('amount_cents')
      .eq('tenant_id', tenantId)
      .eq('sale_id', parsed.data.saleId);
    const alreadyRefunded = (priorRefunds || []).reduce((sum, r) => sum + Number(r.amount_cents ?? 0), 0);
    if (alreadyRefunded + parsed.data.amountCents > Number(saleRow.total_cents)) {
      res.status(409).json({
        error: `Refund exceeds remaining refundable balance (${Math.max(0, Number(saleRow.total_cents) - alreadyRefunded) / 100}).`,
      });
      return;
    }

    const id = makeSafeId('ref');
    const { data, error } = await db
      .from('refunds')
      .insert({
        id,
        tenant_id: tenantId,
        sale_id: parsed.data.saleId,
        receipt_no: String(saleRow.receipt_no),
        branch_id: parsed.data.branchId,
        amount_cents: parsed.data.amountCents,
        reason: parsed.data.reason,
        requested_by_staff_id: parsed.data.requestedByStaffId,
        approved_by_staff_id: overrideRow ? String(overrideRow.manager_staff_id) : parsed.data.approvedByStaffId,
        override_id: overrideRow ? String(overrideRow.id) : null,
        created_by: req.authUser!.id,
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to record refund.' });
      return;
    }
    if (overrideRow) {
      await db
        .from('manager_overrides')
        .update({ used: true })
        .eq('tenant_id', tenantId)
        .eq('id', String(overrideRow.id));
    }
    await writeAudit(db, req.authUser!, tenantId, {
      actorRole: access.role,
      action: 'SALE_REFUND_REVERSAL',
      resourceType: 'refund',
      resourceId: id,
      branchId: parsed.data.branchId,
      summary: `Issued refund reversal of KES ${(parsed.data.amountCents / 100).toFixed(2)} for receipt ${String(saleRow.receipt_no)}.`,
      severity: 'warning',
    });
    await writeCashierActivity(db, {
      tenantId,
      branchId: parsed.data.branchId,
      staffId: parsed.data.requestedByStaffId,
      actorUid: req.authUser!.id,
      actorName: req.authUser!.email || 'Staff',
      actorRole: access.role,
      eventType: 'refund_issued',
      referenceId: String(saleRow.receipt_no),
      amountCents: parsed.data.amountCents,
      summary: `Refund issued for ${String(saleRow.receipt_no)} (${parsed.data.reason}).`,
    });
    res.status(201).json({ refund: mapRefund(data) });
  }));

  app.post('/api/db/tenants/:tenantId/shifts', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const tenantId = req.params.tenantId;
    const access = await authorizeTenant(req, res, tenantId, 'sales.create');
    if (!access) return;
    const parsed = ShiftOpenSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid shift payload.' });
      return;
    }
    const db = req.userClient!;
    const { data, error } = await db
      .from('shifts')
      .insert({
        id: makeSafeId('shf'),
        tenant_id: tenantId,
        branch_id: parsed.data.branchId,
        terminal_id: parsed.data.terminalId,
        staff_id: parsed.data.staffId,
        staff_name: parsed.data.staffName,
        status: 'open',
        opening_float_cents: parsed.data.openingFloatCents,
        expected_cash_cents: parsed.data.openingFloatCents,
        opened_at_iso: new Date().toISOString(),
      })
      .select('*')
      .single();
    if (error || !data) {
      res.status(500).json({ error: error?.message || 'Unable to open shift.' });
      return;
    }
    await writeCashierActivity(db, {
      tenantId,
      branchId: parsed.data.branchId,
      staffId: parsed.data.staffId,
      actorUid: req.authUser!.id,
      actorName: parsed.data.staffName,
      actorRole: access.role,
      eventType: 'shift_opened',
      referenceId: String(data.id),
      amountCents: parsed.data.openingFloatCents,
      summary: `Opened register shift with float KES ${(parsed.data.openingFloatCents / 100).toFixed(2)}.`,
    });
    res.status(201).json({ shift: mapShift(data) });
  }));

  app.patch('/api/db/tenants/:tenantId/shifts/:shiftId', requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const { tenantId, shiftId } = req.params;
    const access = await authorizeTenant(req, res, tenantId, 'sales.create');
    if (!access) return;
    const parsed = ShiftCloseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid shift close payload.' });
      return;
    }
    const db = req.userClient!;
    const { data: shiftRow } = await db
      .from('shifts')
      .select('id, status, branch_id, terminal_id, staff_id, staff_name, opening_float_cents, opened_at_iso')
      .eq('tenant_id', tenantId)
      .eq('id', shiftId)
      .maybeSingle();
    if (!shiftRow) {
      res.status(404).json({ error: 'Shift not found.' });
      return;
    }
    if (shiftRow.status === 'closed') {
      res.status(409).json({ error: 'Shift is already closed.' });
      return;
    }

    const closedAtIso = new Date().toISOString();
    const [{ data: shiftSales }, { data: shiftRefunds }] = await Promise.all([
      db
        .from('sales')
        .select('payment_method, total_cents, cash_tendered_cents, change_due_cents, payment_status')
        .eq('tenant_id', tenantId)
        .eq('cashier_staff_id', String(shiftRow.staff_id))
        .eq('terminal_id', String(shiftRow.terminal_id))
        .gte('created_at', String(shiftRow.opened_at_iso))
        .lte('created_at', closedAtIso),
      db
        .from('refunds')
        .select('amount_cents')
        .eq('tenant_id', tenantId)
        .eq('requested_by_staff_id', String(shiftRow.staff_id))
        .gte('created_at', String(shiftRow.opened_at_iso))
        .lte('created_at', closedAtIso),
    ]);

    const computed = computeShiftTotals(
      (shiftSales || []).map((s) => ({
        paymentMethod: String(s.payment_method),
        totalCents: Number(s.total_cents || 0),
        cashTenderedCents: Number(s.cash_tendered_cents || 0),
        changeDueCents: Number(s.change_due_cents || 0),
        paymentStatus: String(s.payment_status || 'completed'),
      })),
      (shiftRefunds || []).map((r) => ({ amountCents: Number(r.amount_cents || 0) })),
      Number(shiftRow.opening_float_cents || 0),
      parsed.data.closingCountedCents,
    );
    const varianceCents = computed.varianceCents ?? 0;

    // Try updating extended shift columns first; gracefully fall back if migration 004 hasn't run yet
    let updRes = await db
      .from('shifts')
      .update({
        status: 'closed',
        total_cash_sales_cents: computed.totalCashSalesCents,
        total_digital_sales_cents: computed.totalDigitalSalesCents,
        total_credit_sales_cents: computed.totalCreditSalesCents,
        total_refunds_cents: computed.totalRefundsCents,
        transaction_count: computed.transactionCount,
        expected_cash_cents: computed.expectedCashCents,
        closing_counted_cents: parsed.data.closingCountedCents,
        variance_cents: varianceCents,
        closed_at_iso: closedAtIso,
        updated_at: closedAtIso,
      })
      .eq('tenant_id', tenantId)
      .eq('id', shiftId)
      .eq('status', 'open');

    if (updRes.error && String(updRes.error.message || '').toLowerCase().includes('column')) {
      updRes = await db
        .from('shifts')
        .update({
          status: 'closed',
          expected_cash_cents: computed.expectedCashCents,
          closing_counted_cents: parsed.data.closingCountedCents,
          variance_cents: varianceCents,
          closed_at_iso: closedAtIso,
          updated_at: closedAtIso,
        })
        .eq('tenant_id', tenantId)
        .eq('id', shiftId)
        .eq('status', 'open');
    }

    if (updRes.error) {
      res.status(500).json({ error: updRes.error.message });
      return;
    }

    await writeCashierActivity(db, {
      tenantId,
      branchId: String(shiftRow.branch_id),
      staffId: String(shiftRow.staff_id),
      actorUid: req.authUser!.id,
      actorName: String(shiftRow.staff_name),
      actorRole: access.role,
      eventType: 'shift_closed',
      referenceId: shiftId,
      amountCents: parsed.data.closingCountedCents,
      summary: `Closed shift. Expected KES ${(computed.expectedCashCents / 100).toFixed(2)}, Counted KES ${(parsed.data.closingCountedCents / 100).toFixed(2)}, Variance KES ${(varianceCents / 100).toFixed(2)}.`,
      metadata: computed,
    });

    res.json({
      closed: true,
      varianceCents,
      expectedCashCents: computed.expectedCashCents,
      totalCashSalesCents: computed.totalCashSalesCents,
      totalDigitalSalesCents: computed.totalDigitalSalesCents,
      totalCreditSalesCents: computed.totalCreditSalesCents,
      totalRefundsCents: computed.totalRefundsCents,
      transactionCount: computed.transactionCount,
    });
  }));

  app.post('/api/email/send-receipt', authLimiter, requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const emailStatus = getEmailConfigStatus();
    if (!emailStatus.configured) {
      res.status(503).json({
        code: 'RESEND_NOT_CONFIGURED',
        error: 'Resend is not configured yet. Add RESEND_API_KEY and RESEND_FROM_EMAIL in AI Studio Secrets to email receipts.',
        missingKeys: emailStatus.missingKeys,
      });
      return;
    }
    const ReceiptEmailSchema = z.object({
      tenantId: z.string().min(2).max(128).optional(),
      to: z.string().email().max(200),
      businessName: z.string().trim().min(1).max(120),
      receiptNo: z.string().trim().min(1).max(64),
      currency: z.string().trim().min(1).max(12).default('KES'),
      paymentMethod: z.string().trim().min(1).max(40),
      cashierName: z.string().trim().min(1).max(120),
      subtotalCents: z.number().int().min(0),
      discountCents: z.number().int().min(0),
      taxCents: z.number().int().min(0),
      totalCents: z.number().int().min(0),
      items: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(140),
            quantity: z.number().positive(),
            lineTotalCents: z.number().int().min(0),
          }),
        )
        .min(1)
        .max(200),
      note: z.string().max(300).optional(),
    });
    const parsed = ReceiptEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid receipt email payload.' });
      return;
    }
    if (!parsed.data.tenantId) {
      res.status(400).json({ error: 'tenantId is required to send a verified receipt email.' });
      return;
    }
    const access = await authorizeTenant(req, res, parsed.data.tenantId, 'sales.create');
    if (!access) return;
    const { data: saleRow } = await req.userClient!
      .from('sales')
      .select('id')
      .eq('tenant_id', parsed.data.tenantId)
      .eq('receipt_no', parsed.data.receiptNo)
      .maybeSingle();
    if (!saleRow) {
      res.status(404).json({ error: 'Verified sale receipt was not found in this business.' });
      return;
    }
    try {
      const result = await sendReceiptEmail(parsed.data);
      res.json({ sent: true, id: result.id, provider: 'resend' });
    } catch {
      res.status(502).json({ error: 'Unable to send receipt email via Resend.' });
    }
  }));

  app.post('/api/email/send-invite', authLimiter, requireUser, asyncHandler(async (req: AuthedRequest, res) => {
    const emailStatus = getEmailConfigStatus();
    if (!emailStatus.configured) {
      res.status(503).json({
        code: 'RESEND_NOT_CONFIGURED',
        error: 'Resend is not configured yet. Add RESEND_API_KEY and RESEND_FROM_EMAIL in AI Studio Secrets to email invitations.',
        missingKeys: emailStatus.missingKeys,
      });
      return;
    }
    const InviteEmailSchema = z.object({
      to: z.string().email().max(200),
      businessName: z.string().trim().min(1).max(120),
      role: z.string().trim().min(1).max(64),
      inviteToken: z.string().trim().min(20).max(2048),
      expiresAtIso: z.string().trim().min(10).max(64),
    });
    const parsed = InviteEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation email payload.' });
      return;
    }
    const verified = verifyHmacEnvelope<{ tenantId: string; email: string }>(parsed.data.inviteToken);
    if (!verified.valid) {
      res.status(403).json({ error: 'Invitation token signature is invalid or expired.' });
      return;
    }
    const access = await authorizeTenant(req, res, verified.payload.tenantId, 'employees.manage');
    if (!access) return;
    if (verified.payload.email.toLowerCase() !== parsed.data.to.toLowerCase()) {
      res.status(400).json({ error: 'Invitation recipient does not match the signed token.' });
      return;
    }
    const inviteLink = `${getAppBaseUrl(req)}/?invite=${encodeURIComponent(parsed.data.inviteToken)}`;
    try {
      const result = await sendStaffInviteEmail({
        to: parsed.data.to,
        businessName: parsed.data.businessName,
        role: parsed.data.role,
        inviteLink,
        expiresAtIso: parsed.data.expiresAtIso,
      });
      res.json({ sent: true, id: result.id, provider: 'resend' });
    } catch {
      res.status(502).json({ error: 'Unable to send invitation email via Resend.' });
    }
  }));
}
