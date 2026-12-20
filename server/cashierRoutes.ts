import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  canManageRoleAssignment,
  hasPermission,
  isTenantRole,
} from '../shared/permissions.ts';
import type {
  CashierActivityEventType,
  PermissionKey,
  TenantRole,
} from '../shared/types.ts';
import {
  makeSafeId,
  SafeIdSchema,
  StrongPasswordSchema,
  TenantRoleSchema,
} from '../shared/validation.ts';
import {
  getEmailConfigStatus,
  sendCashierTempCredentialsEmail,
  sendStaffInviteEmail,
} from './email.ts';
import {
  asyncHandler,
  createRateLimiter,
  hashSecretScrypt,
  logSecurityEvent,
  signHmacEnvelope,
  verifyHmacEnvelope,
} from './securityHelpers.ts';
import { createAdminClient } from './supabase.ts';
import {
  requireUser,
  resolveTenantAccess,
  type AuthedRequest,
} from './supabaseRoutes.ts';

const INVITE_TTL_HOURS = 48;

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateTemporaryPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*';
  const pick = (chars: string) => chars[crypto.randomInt(0, chars.length)];
  const core = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(symbols),
    pick(symbols),
  ];
  const all = upper + lower + digits + symbols;
  while (core.length < 14) {
    core.push(pick(all));
  }
  // Fisher-Yates shuffle with CSPRNG
  for (let i = core.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [core[i], core[j]] = [core[j], core[i]];
  }
  return core.join('');
}

export function computeShiftTotals(
  shiftSales: Array<{
    paymentMethod: string;
    totalCents: number;
    cashTenderedCents?: number;
    changeDueCents?: number;
    paymentStatus?: string;
  }>,
  shiftRefunds: Array<{ amountCents: number }>,
  openingFloatCents: number,
  closingCountedCents?: number | null,
) {
  let totalCashSalesCents = 0;
  let totalDigitalSalesCents = 0;
  let totalCreditSalesCents = 0;
  let transactionCount = 0;

  for (const s of shiftSales) {
    if (s.paymentStatus === 'failed') continue;
    transactionCount += 1;
    if (s.paymentMethod === 'cash') {
      totalCashSalesCents += Math.round(Number(s.totalCents || 0));
    } else if (s.paymentMethod === 'split') {
      const cashLeg = Math.max(
        0,
        Math.min(
          Math.round(Number(s.totalCents || 0)),
          Math.round(Number(s.cashTenderedCents || 0)) - Math.round(Number(s.changeDueCents || 0)),
        ),
      );
      totalCashSalesCents += cashLeg;
      totalDigitalSalesCents += Math.max(0, Math.round(Number(s.totalCents || 0)) - cashLeg);
    } else if (s.paymentMethod === 'credit') {
      totalCreditSalesCents += Math.round(Number(s.totalCents || 0));
    } else {
      totalDigitalSalesCents += Math.round(Number(s.totalCents || 0));
    }
  }

  const totalRefundsCents = shiftRefunds.reduce(
    (sum, r) => sum + Math.round(Number(r.amountCents || 0)),
    0,
  );
  const expectedCashCents = Math.max(
    0,
    Math.round(openingFloatCents) + totalCashSalesCents - totalRefundsCents,
  );
  const varianceCents =
    typeof closingCountedCents === 'number'
      ? Math.round(closingCountedCents) - expectedCashCents
      : null;

  return {
    totalCashSalesCents,
    totalDigitalSalesCents,
    totalCreditSalesCents,
    totalRefundsCents,
    transactionCount,
    expectedCashCents,
    varianceCents,
  };
}

export function scopeWorkspaceForRole<
  TBranch extends { id: string },
  TStaff extends { id: string; userId?: string; branchId: string; email?: string; phone?: string },
  TProduct extends { branchId: string; costPriceCents: number },
  TSale extends { branchId: string; cashierStaffId: string; createdBy: string },
  TRefund extends { branchId: string; requestedByStaffId: string; createdBy: string },
  TShift extends { branchId: string; staffId: string },
  TOverride extends { branchId: string; requestedByStaffId: string; createdBy: string },
  TCustomer extends { branchId: string; email?: string; phone?: string },
  TMovement extends { branchId: string; unitCostCents: number },
>(
  data: {
    branches: TBranch[];
    staff: TStaff[];
    products: TProduct[];
    sales: TSale[];
    refunds: TRefund[];
    shifts: TShift[];
    overrides: TOverride[];
    customers: TCustomer[];
    stockMovements: TMovement[];
  },
  ctx: {
    role: TenantRole;
    userId: string;
    branchIds: string[];
    canViewCosts: boolean;
  },
) {
  const isAllBranches =
    ctx.role === 'owner' ||
    ctx.role === 'business_admin' ||
    ctx.role === 'accountant' ||
    ctx.role === 'auditor' ||
    ctx.branchIds.length === 0;
  const branchSet = new Set(ctx.branchIds);
  const inBranch = (branchId: string) => isAllBranches || branchSet.has(branchId);

  const myStaff = data.staff.find((s) => s.userId === ctx.userId);
  const isCashier = ctx.role === 'cashier';

  const products = data.products
    .filter((p) => inBranch(p.branchId))
    .map((p) => (ctx.canViewCosts ? p : { ...p, costPriceCents: 0 }));

  const stockMovements = isCashier
    ? []
    : data.stockMovements
        .filter((m) => inBranch(m.branchId))
        .map((m) => (ctx.canViewCosts ? m : { ...m, unitCostCents: 0 }));

  const sales = isCashier
    ? data.sales.filter(
        (s) =>
          inBranch(s.branchId) &&
          ((myStaff && s.cashierStaffId === myStaff.id) || s.createdBy === ctx.userId),
      )
    : data.sales.filter((s) => inBranch(s.branchId));

  const refunds = isCashier
    ? data.refunds.filter(
        (r) =>
          inBranch(r.branchId) &&
          ((myStaff && r.requestedByStaffId === myStaff.id) || r.createdBy === ctx.userId),
      )
    : data.refunds.filter((r) => inBranch(r.branchId));

  const shifts = isCashier
    ? data.shifts.filter((sh) => inBranch(sh.branchId) && myStaff && sh.staffId === myStaff.id)
    : data.shifts.filter((sh) => inBranch(sh.branchId));

  const overrides = isCashier
    ? data.overrides.filter(
        (o) =>
          inBranch(o.branchId) &&
          ((myStaff && o.requestedByStaffId === myStaff.id) || o.createdBy === ctx.userId),
      )
    : data.overrides.filter((o) => inBranch(o.branchId));

  // Cashiers only see active branch names & basic staff list (no other cashiers' private emails/phones)
  const staff = isCashier
    ? data.staff
        .filter((s) => (myStaff ? s.id === myStaff.id : s.userId === ctx.userId))
        .map((s) => s)
    : data.staff.filter((s) => inBranch(s.branchId));

  // Mask sensitive customer contact PII from cashier accounts by default
  const customers = isCashier
    ? data.customers
        .filter((c) => inBranch(c.branchId))
        .map((c) => ({ ...c, email: undefined, phone: undefined }))
    : data.customers.filter((c) => inBranch(c.branchId));

  const branches = isAllBranches ? data.branches : data.branches.filter((b) => branchSet.has(b.id));

  return {
    branches,
    staff,
    products,
    sales,
    refunds,
    shifts,
    overrides,
    customers,
    stockMovements,
  };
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

function isMissingMigrationError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message || '').toLowerCase();
  const code = String((err as { code?: unknown })?.code || '');
  return (
    code === '42703' ||
    code === '42P01' ||
    code === 'PGRST204' ||
    msg.includes('column') && msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('cashier_activity_logs')
  );
}

export async function writeCashierActivity(
  db: SupabaseClient,
  input: {
    tenantId: string;
    branchId: string;
    staffId?: string | null;
    actorUid?: string | null;
    actorName: string;
    actorRole: string;
    eventType: CashierActivityEventType;
    referenceId?: string | null;
    amountCents?: number;
    summary: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const admin = createAdminClient() || db;
    await admin.from('cashier_activity_logs').insert({
      id: makeSafeId('act'),
      tenant_id: input.tenantId,
      branch_id: input.branchId,
      staff_id: input.staffId || null,
      actor_uid: input.actorUid || null,
      actor_name: input.actorName.slice(0, 120),
      actor_role: input.actorRole.slice(0, 48),
      event_type: input.eventType,
      reference_id: input.referenceId || null,
      amount_cents: Math.round(Number(input.amountCents || 0)),
      summary: input.summary.slice(0, 400),
      metadata: input.metadata || {},
    });
  } catch {
    // Non-fatal until migration 004_cashier_management.sql is applied
  }
}

const CashierCreateSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(40).optional(),
  employeeCode: z.string().trim().min(2).max(24),
  branchId: SafeIdSchema,
  role: TenantRoleSchema,
  onboardingMode: z.enum(['invite', 'temp_password']).default('invite'),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.').optional().or(z.literal('')),
  maxDiscountPct: z.number().min(0).max(100).default(5),
  maxRefundCents: z.number().min(0).max(500_000_000).default(0),
});

const CashierUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(40).optional().nullable(),
  branchId: SafeIdSchema.optional(),
  role: TenantRoleSchema.optional(),
  maxDiscountPct: z.number().min(0).max(100).optional(),
  maxRefundCents: z.number().min(0).max(500_000_000).optional(),
  customPermissions: z.array(z.string().max(48)).max(25).optional(),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.').optional().or(z.literal('')),
});

const CashierStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'deactivated']),
  reason: z.string().trim().max(240).optional(),
});

const ResetAccessSchema = z.object({
  mode: z.enum(['invite', 'temp_password']).default('invite'),
});

const ActivityLogPostSchema = z.object({
  branchId: SafeIdSchema,
  eventType: z.enum([
    'discount_applied',
    'sale_cancelled',
    'sale_voided',
    'drawer_opened',
    'payment_recorded',
  ]),
  referenceId: z.string().trim().max(96).optional(),
  amountCents: z.number().int().min(0).max(1_000_000_000).default(0),
  summary: z.string().trim().min(2).max(300),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const InviteAcceptSchema = z.object({
  token: z.string().min(20).max(2048),
  password: StrongPasswordSchema,
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.').optional().or(z.literal('')),
});

const FirstLoginPasswordSchema = z.object({
  newPassword: StrongPasswordSchema,
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.').optional().or(z.literal('')),
});

function mapActivityRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    branchId: r.branch_id,
    ...(r.staff_id ? { staffId: r.staff_id } : {}),
    ...(r.actor_uid ? { actorUid: r.actor_uid } : {}),
    actorName: r.actor_name || '',
    actorRole: r.actor_role || '',
    eventType: r.event_type,
    ...(r.reference_id ? { referenceId: r.reference_id } : {}),
    amountCents: Number(r.amount_cents ?? 0),
    summary: r.summary || '',
    metadata: r.metadata || {},
    createdAt: r.created_at,
  };
}

function mapStaffPublic(r: Record<string, unknown>) {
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

export function registerCashierRoutes(app: Express): void {
  const adminLimiter = createRateLimiter(30, 60_000);
  const inviteLimiter = createRateLimiter(15, 60_000);

  // 1. Admin creates a cashier/staff account (email invite OR one-time temporary password)
  app.post(
    '/api/db/tenants/:tenantId/cashiers',
    adminLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const tenantId = req.params.tenantId;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'employees.manage')) {
        logSecurityEvent({
          event: 'cashier_create_denied',
          outcome: 'blocked',
          actor: req.authUser?.id,
          tenantId,
          detail: `role=${access.role}`,
        });
        res.status(403).json({ error: 'Only the business owner or authorized administrator can add staff accounts.' });
        return;
      }

      const parsed = CashierCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid staff account details.' });
        return;
      }
      if (!canManageRoleAssignment(access.role, parsed.data.role)) {
        res.status(403).json({ error: 'You do not have permission to assign this role.' });
        return;
      }

      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({
          code: 'ADMIN_KEY_REQUIRED',
          error: 'SUPABASE_SERVICE_ROLE_KEY is required to create independent staff login accounts.',
        });
        return;
      }

      const emailLower = parsed.data.email.trim().toLowerCase();
      const employeeCode = parsed.data.employeeCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
      if (employeeCode.length < 2) {
        res.status(400).json({ error: 'Employee ID must contain at least 2 alphanumeric characters.' });
        return;
      }

      // Verify branch belongs to tenant
      const { data: branchRow } = await admin
        .from('branches')
        .select('id, name')
        .eq('tenant_id', tenantId)
        .eq('id', parsed.data.branchId)
        .maybeSingle();
      if (!branchRow) {
        res.status(400).json({ error: 'Selected branch does not exist in this business.' });
        return;
      }

      const { data: tenantRow } = await admin
        .from('tenants')
        .select('id, name')
        .eq('id', tenantId)
        .maybeSingle();
      const businessName = String(tenantRow?.name || 'Retail360 Business');

      // Duplicate check (employeeCode + email)
      const { data: dupCode } = await admin
        .from('staff')
        .select('id')
        .eq('tenant_id', tenantId)
        .ilike('employee_code', employeeCode)
        .maybeSingle();
      if (dupCode) {
        res.status(409).json({ error: `Employee ID "${employeeCode}" is already registered in this business.` });
        return;
      }

      const { data: dupEmail, error: dupEmailErr } = await admin
        .from('staff')
        .select('id')
        .eq('tenant_id', tenantId)
        .ilike('email', emailLower)
        .maybeSingle();
      if (dupEmailErr && isMissingMigrationError(dupEmailErr)) {
        res.status(503).json({
          code: 'CASHIER_MIGRATION_REQUIRED',
          error: 'Run supabase/migrations/004_cashier_management.sql in your Supabase SQL Editor to enable independent cashier accounts.',
        });
        return;
      }
      if (dupEmail) {
        res.status(409).json({ error: `An employee with email "${emailLower}" is already registered.` });
        return;
      }

      const staffId = makeSafeId('emp');
      const pinCred = parsed.data.pin ? hashSecretScrypt(parsed.data.pin) : { salt: '', hash: '' };
      let createdUserId: string | null = null;
      let tempPassword: string | undefined;
      let inviteLink: string | undefined;
      let inviteTokenHash: string | null = null;
      let inviteExpiresAt: string | null = null;
      let accountStatus: 'invited' | 'active' = 'invited';
      let mustChangePassword = true;
      let emailSent = false;
      let emailNote: string | undefined;

      if (parsed.data.onboardingMode === 'temp_password') {
        tempPassword = generateTemporaryPassword();
        const { data: authCreated, error: authErr } = await admin.auth.admin.createUser({
          email: emailLower,
          password: tempPassword,
          email_confirm: true,
          user_metadata: {
            full_name: parsed.data.fullName,
            must_change_password: true,
            invited_tenant_id: tenantId,
          },
        });
        if (authErr || !authCreated?.user) {
          const msg = authErr?.message || 'Unable to provision login account.';
          if (msg.toLowerCase().includes('already')) {
            res.status(409).json({ error: 'An account with this email address already exists. Use Email Invite instead.' });
            return;
          }
          res.status(400).json({ error: msg });
          return;
        }
        createdUserId = authCreated.user.id;
        accountStatus = 'active';
        mustChangePassword = true;

        await admin.from('tenant_members').insert({
          tenant_id: tenantId,
          user_id: createdUserId,
          email: emailLower,
          display_name: parsed.data.fullName,
          role: parsed.data.role,
          branch_ids: [parsed.data.branchId],
          status: 'active',
        });

        if (getEmailConfigStatus().configured) {
          try {
            await sendCashierTempCredentialsEmail({
              to: emailLower,
              fullName: parsed.data.fullName,
              businessName,
              branchName: String(branchRow.name),
              employeeCode,
              role: parsed.data.role,
              tempPassword,
              loginUrl: getAppBaseUrl(req),
            });
            emailSent = true;
          } catch (mailErr) {
            emailNote = mailErr instanceof Error ? mailErr.message : 'Email delivery failed.';
          }
        } else {
          emailNote = 'Resend is not configured. Share the temporary password securely with the cashier.';
        }
      } else {
        const expiresAtMs = Date.now() + INVITE_TTL_HOURS * 3600_000;
        inviteExpiresAt = new Date(expiresAtMs).toISOString();
        const rawInviteToken = signHmacEnvelope({
          kind: 'staff_invite',
          tenantId,
          staffId,
          businessName,
          inviterOrg: businessName,
          email: emailLower,
          role: parsed.data.role,
          branchId: parsed.data.branchId,
          branchName: String(branchRow.name),
          fullName: parsed.data.fullName,
          employeeCode,
          expiresAtIso: inviteExpiresAt,
          nonce: crypto.randomBytes(8).toString('hex'),
        });
        inviteTokenHash = hashInviteToken(rawInviteToken);
        inviteLink = `${getAppBaseUrl(req)}/?invite=${encodeURIComponent(rawInviteToken)}`;
        accountStatus = 'invited';
        mustChangePassword = true;

        if (getEmailConfigStatus().configured) {
          try {
            await sendStaffInviteEmail({
              to: emailLower,
              businessName,
              role: parsed.data.role,
              inviteLink,
              expiresAtIso: inviteExpiresAt,
            });
            emailSent = true;
          } catch (mailErr) {
            emailNote = mailErr instanceof Error ? mailErr.message : 'Email delivery failed.';
          }
        } else {
          emailNote = 'Resend is not configured. Copy and share the one-time invite link with the cashier.';
        }
      }

      const { data: staffRow, error: insertErr } = await admin
        .from('staff')
        .insert({
          id: staffId,
          tenant_id: tenantId,
          user_id: createdUserId,
          employee_code: employeeCode,
          full_name: parsed.data.fullName,
          email: emailLower,
          phone: parsed.data.phone?.trim() || null,
          role: parsed.data.role,
          branch_id: parsed.data.branchId,
          pin_salt: pinCred.salt,
          pin_hash: pinCred.hash,
          rfid_enabled: false,
          max_discount_pct: parsed.data.maxDiscountPct,
          max_refund_cents: Math.round(parsed.data.maxRefundCents),
          account_status: accountStatus,
          must_change_password: mustChangePassword,
          invite_token_hash: inviteTokenHash,
          invite_expires_at: inviteExpiresAt,
          active: accountStatus === 'active',
        })
        .select('id,tenant_id,user_id,employee_code,full_name,email,phone,role,branch_id,rfid_enabled,max_discount_pct,max_refund_cents,custom_permissions,account_status,must_change_password,invite_expires_at,last_login_at,active,created_at,updated_at')
        .single();

      if (insertErr || !staffRow) {
        if (createdUserId) {
          await admin.auth.admin.deleteUser(createdUserId);
        }
        res.status(isMissingMigrationError(insertErr) ? 503 : 500).json({
          error: isMissingMigrationError(insertErr)
            ? 'Run supabase/migrations/004_cashier_management.sql in Supabase first.'
            : insertErr?.message || 'Unable to register cashier.',
        });
        return;
      }

      await admin.from('audit_logs').insert({
        id: makeSafeId('aud'),
        tenant_id: tenantId,
        actor_uid: req.authUser!.id,
        actor_email: req.authUser!.email || '',
        actor_role: access.role,
        action: parsed.data.onboardingMode === 'invite' ? 'CASHIER_INVITED' : 'CASHIER_CREATED',
        resource_type: 'staff',
        resource_id: staffId,
        branch_id: parsed.data.branchId,
        summary: `Added ${parsed.data.fullName} (${employeeCode}) as ${parsed.data.role} at ${String(branchRow.name)} via ${parsed.data.onboardingMode}.`,
        severity: 'info',
      });

      await writeCashierActivity(admin, {
        tenantId,
        branchId: parsed.data.branchId,
        staffId,
        actorUid: req.authUser!.id,
        actorName: req.authUser!.email || 'Admin',
        actorRole: access.role,
        eventType: parsed.data.onboardingMode === 'invite' ? 'cashier_invited' : 'cashier_created',
        referenceId: employeeCode,
        summary: `Created ${parsed.data.role} account for ${parsed.data.fullName} (${emailLower}).`,
      });

      res.status(201).json({
        staff: mapStaffPublic(staffRow),
        onboardingMode: parsed.data.onboardingMode,
        emailSent,
        ...(emailNote ? { emailNote } : {}),
        ...(inviteLink ? { inviteLink } : {}),
        ...(tempPassword ? { tempPassword } : {}),
      });
    }),
  );

  // 2. Admin edits staff details, branch, role, limits, permissions, or PIN
  app.patch(
    '/api/db/tenants/:tenantId/cashiers/:staffId',
    adminLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, staffId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'employees.manage')) {
        res.status(403).json({ error: 'Only the business owner or administrator can modify staff records.' });
        return;
      }
      const parsed = CashierUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update details.' });
        return;
      }
      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required for staff updates.' });
        return;
      }

      const { data: existing } = await admin
        .from('staff')
        .select('id, user_id, role, branch_id, full_name, employee_code')
        .eq('tenant_id', tenantId)
        .eq('id', staffId)
        .maybeSingle();
      if (!existing) {
        res.status(404).json({ error: 'Staff record not found.' });
        return;
      }
      const currentRole = String(existing.role) as TenantRole;
      if (!canManageRoleAssignment(access.role, currentRole)) {
        res.status(403).json({ error: 'Only the business owner can modify owner or administrator accounts.' });
        return;
      }
      if (parsed.data.role && !canManageRoleAssignment(access.role, parsed.data.role)) {
        res.status(403).json({ error: 'You cannot assign a role above your authorization level.' });
        return;
      }

      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (parsed.data.fullName !== undefined) updates.full_name = parsed.data.fullName;
      if (parsed.data.phone !== undefined) updates.phone = parsed.data.phone || null;
      if (parsed.data.branchId !== undefined) updates.branch_id = parsed.data.branchId;
      if (parsed.data.role !== undefined) updates.role = parsed.data.role;
      if (parsed.data.maxDiscountPct !== undefined) updates.max_discount_pct = parsed.data.maxDiscountPct;
      if (parsed.data.maxRefundCents !== undefined) updates.max_refund_cents = Math.round(parsed.data.maxRefundCents);
      if (parsed.data.customPermissions !== undefined) updates.custom_permissions = parsed.data.customPermissions;
      if (parsed.data.pin) {
        const pinCred = hashSecretScrypt(parsed.data.pin);
        updates.pin_salt = pinCred.salt;
        updates.pin_hash = pinCred.hash;
      }

      const { data: updated, error: updErr } = await admin
        .from('staff')
        .update(updates)
        .eq('tenant_id', tenantId)
        .eq('id', staffId)
        .select('id,tenant_id,user_id,employee_code,full_name,email,phone,role,branch_id,rfid_enabled,max_discount_pct,max_refund_cents,custom_permissions,account_status,must_change_password,invite_expires_at,last_login_at,active,created_at,updated_at')
        .single();

      if (updErr || !updated) {
        res.status(500).json({ error: updErr?.message || 'Unable to update staff profile.' });
        return;
      }

      // Sync linked tenant_members role and branch scope
      if (existing.user_id && (parsed.data.role || parsed.data.branchId || parsed.data.fullName)) {
        const memUpd: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (parsed.data.role) memUpd.role = parsed.data.role;
        if (parsed.data.branchId) memUpd.branch_ids = [parsed.data.branchId];
        if (parsed.data.fullName) memUpd.display_name = parsed.data.fullName;
        await admin
          .from('tenant_members')
          .update(memUpd)
          .eq('tenant_id', tenantId)
          .eq('user_id', String(existing.user_id));
      }

      await admin.from('audit_logs').insert({
        id: makeSafeId('aud'),
        tenant_id: tenantId,
        actor_uid: req.authUser!.id,
        actor_email: req.authUser!.email || '',
        actor_role: access.role,
        action: 'CASHIER_UPDATED',
        resource_type: 'staff',
        resource_id: staffId,
        branch_id: String(updated.branch_id),
        summary: `Updated ${String(updated.full_name)} (${String(updated.employee_code)}) role/branch/permissions.`,
        severity: 'info',
      });

      await writeCashierActivity(admin, {
        tenantId,
        branchId: String(updated.branch_id),
        staffId,
        actorUid: req.authUser!.id,
        actorName: req.authUser!.email || 'Admin',
        actorRole: access.role,
        eventType: 'cashier_updated',
        referenceId: String(updated.employee_code),
        summary: `Updated details/role (${String(updated.role)}) or branch assignment.`,
      });

      res.json({ staff: mapStaffPublic(updated) });
    }),
  );

  // 3. Suspend, reactivate, or deactivate staff account
  app.post(
    '/api/db/tenants/:tenantId/cashiers/:staffId/status',
    adminLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, staffId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'employees.manage')) {
        res.status(403).json({ error: 'Only administrators can change employee account status.' });
        return;
      }
      const parsed = CashierStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid account status.' });
        return;
      }
      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required to update account status.' });
        return;
      }

      const { data: existing } = await admin
        .from('staff')
        .select('id, user_id, role, branch_id, full_name, employee_code')
        .eq('tenant_id', tenantId)
        .eq('id', staffId)
        .maybeSingle();
      if (!existing) {
        res.status(404).json({ error: 'Staff record not found.' });
        return;
      }
      if (!canManageRoleAssignment(access.role, String(existing.role) as TenantRole)) {
        res.status(403).json({ error: 'Only the business owner can suspend or deactivate this account.' });
        return;
      }
      if (existing.user_id && String(existing.user_id) === req.authUser!.id && parsed.data.status !== 'active') {
        res.status(400).json({ error: 'You cannot suspend or deactivate your own account.' });
        return;
      }

      const isActive = parsed.data.status === 'active';
      const { data: updated, error: updErr } = await admin
        .from('staff')
        .update({
          account_status: parsed.data.status,
          active: isActive,
          ...(isActive ? {} : { invite_token_hash: null, invite_expires_at: null }),
          updated_at: new Date().toISOString(),
        })
        .eq('tenant_id', tenantId)
        .eq('id', staffId)
        .select('id,tenant_id,user_id,employee_code,full_name,email,phone,role,branch_id,rfid_enabled,max_discount_pct,max_refund_cents,custom_permissions,account_status,must_change_password,invite_expires_at,last_login_at,active,created_at,updated_at')
        .single();

      if (updErr || !updated) {
        res.status(500).json({ error: updErr?.message || 'Unable to update status.' });
        return;
      }

      if (existing.user_id) {
        await admin
          .from('tenant_members')
          .update({ status: parsed.data.status, updated_at: new Date().toISOString() })
          .eq('tenant_id', tenantId)
          .eq('user_id', String(existing.user_id));

        await admin.auth.admin.updateUserById(String(existing.user_id), {
          ban_duration: isActive ? 'none' : '87600h',
        });
      }

      const eventMap: Record<typeof parsed.data.status, CashierActivityEventType> = {
        active: 'cashier_reactivated',
        suspended: 'cashier_suspended',
        deactivated: 'cashier_deactivated',
      };

      await admin.from('audit_logs').insert({
        id: makeSafeId('aud'),
        tenant_id: tenantId,
        actor_uid: req.authUser!.id,
        actor_email: req.authUser!.email || '',
        actor_role: access.role,
        action: eventMap[parsed.data.status].toUpperCase(),
        resource_type: 'staff',
        resource_id: staffId,
        branch_id: String(existing.branch_id),
        summary: `Set ${String(existing.full_name)} (${String(existing.employee_code)}) status to ${parsed.data.status}.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`,
        severity: parsed.data.status === 'active' ? 'info' : 'warning',
      });

      await writeCashierActivity(admin, {
        tenantId,
        branchId: String(existing.branch_id),
        staffId,
        actorUid: req.authUser!.id,
        actorName: req.authUser!.email || 'Admin',
        actorRole: access.role,
        eventType: eventMap[parsed.data.status],
        referenceId: String(existing.employee_code),
        summary: `Account marked ${parsed.data.status}${parsed.data.reason ? ` — ${parsed.data.reason}` : ''}.`,
      });

      res.json({ staff: mapStaffPublic(updated) });
    }),
  );

  // 4. Reset account access (re-send invite link OR issue one-time temporary password)
  app.post(
    '/api/db/tenants/:tenantId/cashiers/:staffId/reset-access',
    adminLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, staffId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'employees.manage')) {
        res.status(403).json({ error: 'Only administrators can reset employee account access.' });
        return;
      }
      const parsed = ResetAccessSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid reset mode.' });
        return;
      }
      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required.' });
        return;
      }

      const { data: staffRow } = await admin
        .from('staff')
        .select('id, user_id, email, full_name, employee_code, role, branch_id')
        .eq('tenant_id', tenantId)
        .eq('id', staffId)
        .maybeSingle();
      if (!staffRow || !staffRow.email) {
        res.status(404).json({ error: 'Staff account with an email address was not found.' });
        return;
      }
      if (!canManageRoleAssignment(access.role, String(staffRow.role) as TenantRole)) {
        res.status(403).json({ error: 'Only the business owner can reset access for this role.' });
        return;
      }

      const { data: tenantRow } = await admin.from('tenants').select('name').eq('id', tenantId).maybeSingle();
      const { data: branchRow } = await admin.from('branches').select('name').eq('id', String(staffRow.branch_id)).maybeSingle();
      const businessName = String(tenantRow?.name || 'Retail360 Business');
      const branchName = String(branchRow?.name || 'Branch');
      const emailLower = String(staffRow.email).toLowerCase();

      let tempPassword: string | undefined;
      let inviteLink: string | undefined;
      let emailSent = false;
      let emailNote: string | undefined;

      if (parsed.data.mode === 'temp_password' && staffRow.user_id) {
        tempPassword = generateTemporaryPassword();
        const { error: updAuthErr } = await admin.auth.admin.updateUserById(String(staffRow.user_id), {
          password: tempPassword,
          ban_duration: 'none',
          user_metadata: {
            full_name: String(staffRow.full_name),
            must_change_password: true,
          },
        });
        if (updAuthErr) {
          res.status(500).json({ error: updAuthErr.message });
          return;
        }
        await admin
          .from('staff')
          .update({
            must_change_password: true,
            account_status: 'active',
            active: true,
            updated_at: new Date().toISOString(),
          })
          .eq('id', staffId)
          .eq('tenant_id', tenantId);
        await admin
          .from('tenant_members')
          .update({ status: 'active', updated_at: new Date().toISOString() })
          .eq('tenant_id', tenantId)
          .eq('user_id', String(staffRow.user_id));

        if (getEmailConfigStatus().configured) {
          try {
            await sendCashierTempCredentialsEmail({
              to: emailLower,
              fullName: String(staffRow.full_name),
              businessName,
              branchName,
              employeeCode: String(staffRow.employee_code),
              role: String(staffRow.role),
              tempPassword,
              loginUrl: getAppBaseUrl(req),
            });
            emailSent = true;
          } catch (mailErr) {
            emailNote = mailErr instanceof Error ? mailErr.message : 'Email delivery failed.';
          }
        } else {
          emailNote = 'Resend is not configured. Share the temporary password securely.';
        }
      } else {
        const inviteExpiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3600_000).toISOString();
        const rawInviteToken = signHmacEnvelope({
          kind: 'staff_invite',
          tenantId,
          staffId,
          businessName,
          inviterOrg: businessName,
          email: emailLower,
          role: String(staffRow.role),
          branchId: String(staffRow.branch_id),
          branchName,
          fullName: String(staffRow.full_name),
          employeeCode: String(staffRow.employee_code),
          expiresAtIso: inviteExpiresAt,
          nonce: crypto.randomBytes(8).toString('hex'),
        });
        await admin
          .from('staff')
          .update({
            invite_token_hash: hashInviteToken(rawInviteToken),
            invite_expires_at: inviteExpiresAt,
            must_change_password: true,
            updated_at: new Date().toISOString(),
          })
          .eq('id', staffId)
          .eq('tenant_id', tenantId);

        inviteLink = `${getAppBaseUrl(req)}/?invite=${encodeURIComponent(rawInviteToken)}`;
        if (getEmailConfigStatus().configured) {
          try {
            await sendStaffInviteEmail({
              to: emailLower,
              businessName,
              role: String(staffRow.role),
              inviteLink,
              expiresAtIso: inviteExpiresAt,
            });
            emailSent = true;
          } catch (mailErr) {
            emailNote = mailErr instanceof Error ? mailErr.message : 'Email delivery failed.';
          }
        } else {
          emailNote = 'Resend is not configured. Copy and share the new invite link securely.';
        }
      }

      await writeCashierActivity(admin, {
        tenantId,
        branchId: String(staffRow.branch_id),
        staffId,
        actorUid: req.authUser!.id,
        actorName: req.authUser!.email || 'Admin',
        actorRole: access.role,
        eventType: 'access_reset',
        referenceId: String(staffRow.employee_code),
        summary: `Reset account access via ${parsed.data.mode}.`,
      });

      res.json({
        reset: true,
        emailSent,
        ...(emailNote ? { emailNote } : {}),
        ...(inviteLink ? { inviteLink } : {}),
        ...(tempPassword ? { tempPassword } : {}),
      });
    }),
  );

  // 5. Detailed cashier activity timeline & performance stats
  app.get(
    '/api/db/tenants/:tenantId/cashiers/:staffId/activity',
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, staffId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const db = createAdminClient() || req.userClient!;
      const { data: targetStaff } = await db
        .from('staff')
        .select('id, user_id, full_name, employee_code, email, phone, role, branch_id, account_status, active, last_login_at')
        .eq('tenant_id', tenantId)
        .eq('id', staffId)
        .maybeSingle();

      if (!targetStaff) {
        res.status(404).json({ error: 'Employee not found.' });
        return;
      }

      const isSelf = Boolean(targetStaff.user_id && String(targetStaff.user_id) === req.authUser!.id);
      const canInspectOthers =
        hasPermission(access.role, 'employees.manage') ||
        hasPermission(access.role, 'audit.view');
      if (!isSelf && !canInspectOthers) {
        res.status(403).json({ error: 'You cannot view another cashier’s restricted activity records.' });
        return;
      }

      const [{ data: sales }, { data: refunds }, { data: shifts }, activityRes] = await Promise.all([
        db
          .from('sales')
          .select('id, receipt_no, total_cents, discount_cents, payment_method, payment_status, cash_tendered_cents, change_due_cents, created_at')
          .eq('tenant_id', tenantId)
          .eq('cashier_staff_id', staffId)
          .order('created_at', { ascending: false })
          .limit(100),
        db
          .from('refunds')
          .select('id, receipt_no, amount_cents, reason, created_at')
          .eq('tenant_id', tenantId)
          .eq('requested_by_staff_id', staffId)
          .order('created_at', { ascending: false })
          .limit(50),
        db
          .from('shifts')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('staff_id', staffId)
          .order('created_at', { ascending: false })
          .limit(30),
        db
          .from('cashier_activity_logs')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('staff_id', staffId)
          .order('created_at', { ascending: false })
          .limit(100),
      ]);

      const salesList = (sales || []) as Record<string, unknown>[];
      const refundList = (refunds || []) as Record<string, unknown>[];
      const shiftList = (shifts || []) as Record<string, unknown>[];
      const activityRows = activityRes.error ? [] : ((activityRes.data || []) as Record<string, unknown>[]);

      const totalSalesCents = salesList.reduce((sum, s) => sum + Number(s.total_cents || 0), 0);
      const totalDiscountsCents = salesList.reduce((sum, s) => sum + Number(s.discount_cents || 0), 0);
      const totalRefundsCents = refundList.reduce((sum, r) => sum + Number(r.amount_cents || 0), 0);

      res.json({
        staff: mapStaffPublic(targetStaff),
        stats: {
          transactionCount: salesList.length,
          totalSalesCents,
          totalDiscountsCents,
          refundCount: refundList.length,
          totalRefundsCents,
          shiftCount: shiftList.length,
        },
        sales: salesList.map((s) => ({
          id: s.id,
          receiptNo: s.receipt_no,
          totalCents: Number(s.total_cents || 0),
          discountCents: Number(s.discount_cents || 0),
          paymentMethod: s.payment_method,
          paymentStatus: s.payment_status,
          createdAt: s.created_at,
        })),
        refunds: refundList.map((r) => ({
          id: r.id,
          receiptNo: r.receipt_no,
          amountCents: Number(r.amount_cents || 0),
          reason: r.reason,
          createdAt: r.created_at,
        })),
        shifts: shiftList.map((sh) => ({
          id: sh.id,
          status: sh.status,
          openingFloatCents: Number(sh.opening_float_cents || 0),
          totalCashSalesCents: Number(sh.total_cash_sales_cents || 0),
          totalDigitalSalesCents: Number(sh.total_digital_sales_cents || 0),
          expectedCashCents: Number(sh.expected_cash_cents || 0),
          closingCountedCents: sh.closing_counted_cents != null ? Number(sh.closing_counted_cents) : undefined,
          varianceCents: sh.variance_cents != null ? Number(sh.variance_cents) : undefined,
          openedAtIso: sh.opened_at_iso,
          closedAtIso: sh.closed_at_iso,
        })),
        activity: activityRows.map(mapActivityRow),
      });
    }),
  );

  // 6. Log cashier runtime events (cancel, void, discount, drawer open)
  app.post(
    '/api/db/tenants/:tenantId/activity/log',
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const tenantId = req.params.tenantId;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const parsed = ActivityLogPostSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid activity event.' });
        return;
      }
      const db = createAdminClient() || req.userClient!;
      const { data: myStaff } = await db
        .from('staff')
        .select('id, full_name, branch_id')
        .eq('tenant_id', tenantId)
        .eq('user_id', req.authUser!.id)
        .maybeSingle();

      await writeCashierActivity(db, {
        tenantId,
        branchId: String(myStaff?.branch_id || parsed.data.branchId),
        staffId: myStaff?.id ? String(myStaff.id) : null,
        actorUid: req.authUser!.id,
        actorName: String(myStaff?.full_name || req.authUser!.email || 'User'),
        actorRole: access.role,
        eventType: parsed.data.eventType,
        referenceId: parsed.data.referenceId,
        amountCents: parsed.data.amountCents,
        summary: parsed.data.summary,
        metadata: parsed.data.metadata,
      });
      res.status(201).json({ recorded: true });
    }),
  );

  // 7. Server-computed shift reconciliation report
  app.get(
    '/api/db/tenants/:tenantId/shifts/:shiftId/report',
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, shiftId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const db = createAdminClient() || req.userClient!;
      const { data: shift } = await db
        .from('shifts')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', shiftId)
        .maybeSingle();
      if (!shift) {
        res.status(404).json({ error: 'Shift not found.' });
        return;
      }

      if (access.role === 'cashier') {
        const { data: myStaff } = await db
          .from('staff')
          .select('id')
          .eq('tenant_id', tenantId)
          .eq('user_id', req.authUser!.id)
          .maybeSingle();
        if (!myStaff || String(myStaff.id) !== String(shift.staff_id)) {
          res.status(403).json({ error: 'You cannot inspect another cashier’s shift report.' });
          return;
        }
      }

      const endBound = shift.closed_at_iso ? String(shift.closed_at_iso) : new Date().toISOString();
      const [{ data: sales }, { data: refunds }] = await Promise.all([
        db
          .from('sales')
          .select('payment_method, total_cents, cash_tendered_cents, change_due_cents, payment_status')
          .eq('tenant_id', tenantId)
          .eq('cashier_staff_id', String(shift.staff_id))
          .eq('terminal_id', String(shift.terminal_id))
          .gte('created_at', String(shift.opened_at_iso))
          .lte('created_at', endBound),
        db
          .from('refunds')
          .select('amount_cents')
          .eq('tenant_id', tenantId)
          .eq('requested_by_staff_id', String(shift.staff_id))
          .gte('created_at', String(shift.opened_at_iso))
          .lte('created_at', endBound),
      ]);

      const totals = computeShiftTotals(
        (sales || []).map((s) => ({
          paymentMethod: String(s.payment_method),
          totalCents: Number(s.total_cents || 0),
          cashTenderedCents: Number(s.cash_tendered_cents || 0),
          changeDueCents: Number(s.change_due_cents || 0),
          paymentStatus: String(s.payment_status || 'completed'),
        })),
        (refunds || []).map((r) => ({ amountCents: Number(r.amount_cents || 0) })),
        Number(shift.opening_float_cents || 0),
        shift.closing_counted_cents != null ? Number(shift.closing_counted_cents) : null,
      );

      res.json({
        shift: {
          id: shift.id,
          staffId: shift.staff_id,
          staffName: shift.staff_name,
          branchId: shift.branch_id,
          terminalId: shift.terminal_id,
          status: shift.status,
          openedAtIso: shift.opened_at_iso,
          closedAtIso: shift.closed_at_iso,
          openingFloatCents: Number(shift.opening_float_cents || 0),
          closingCountedCents: shift.closing_counted_cents != null ? Number(shift.closing_counted_cents) : null,
        },
        report: totals,
      });
    }),
  );

  // 8. Public inspect staff invitation token (verifies HMAC + DB single-use status)
  app.post(
    '/api/auth/staff-invite/inspect',
    inviteLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const tok = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      if (tok.length < 20) {
        res.status(400).json({ valid: false, reason: 'invalid_reset_link', error: 'Invalid invitation token.' });
        return;
      }
      const verified = verifyHmacEnvelope<{
        kind?: string;
        tenantId: string;
        staffId?: string;
        businessName: string;
        inviterOrg: string;
        email: string;
        role: string;
        branchId?: string;
        branchName?: string;
        fullName?: string;
        employeeCode?: string;
        expiresAtIso: string;
      }>(tok);
      if (!verified.valid || !verified.payload) {
        res.status(401).json({ valid: false, reason: 'invalid_reset_link', error: 'Invitation signature is invalid or corrupted.' });
        return;
      }
      const p = verified.payload;
      if (Date.now() > Date.parse(p.expiresAtIso)) {
        res.status(410).json({ valid: false, reason: 'expired_invitation', error: 'This staff invitation has expired.' });
        return;
      }

      if (p.staffId) {
        const admin = createAdminClient();
        if (admin) {
          const { data: row } = await admin
            .from('staff')
            .select('invite_token_hash, account_status')
            .eq('tenant_id', p.tenantId)
            .eq('id', p.staffId)
            .maybeSingle();
          if (!row || row.invite_token_hash !== hashInviteToken(tok)) {
            res.status(401).json({
              valid: false,
              reason: 'invalid_reset_link',
              error: 'This invitation link has already been used or replaced.',
            });
            return;
          }
          if (row.account_status === 'deactivated' || row.account_status === 'suspended') {
            res.status(403).json({
              valid: false,
              reason: 'invalid_reset_link',
              error: 'This staff invitation has been revoked by an administrator.',
            });
            return;
          }
        }
      }

      res.json({
        valid: true,
        invitation: {
          tenantId: p.tenantId,
          businessName: p.businessName,
          inviterOrg: p.inviterOrg,
          email: p.email,
          role: p.role,
          branchName: p.branchName || '',
          fullName: p.fullName || '',
          employeeCode: p.employeeCode || '',
          expiresAtIso: p.expiresAtIso,
        },
      });
    }),
  );

  // 9. Cashier accepts invitation, sets their OWN password, activates login & staff linkage
  app.post(
    '/api/auth/staff-invite/accept',
    inviteLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = InviteAcceptSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation acceptance request.' });
        return;
      }
      const verified = verifyHmacEnvelope<{
        tenantId: string;
        staffId: string;
        branchId: string;
        email: string;
        role: string;
        fullName: string;
        employeeCode: string;
        expiresAtIso: string;
      }>(parsed.data.token);
      if (!verified.valid || !verified.payload || !verified.payload.staffId) {
        res.status(401).json({ error: 'Invitation token is invalid or corrupted.' });
        return;
      }
      const p = verified.payload;
      if (Date.now() > Date.parse(p.expiresAtIso)) {
        res.status(410).json({ error: 'This staff invitation has expired. Ask your admin to send a new one.' });
        return;
      }
      if (!isTenantRole(p.role)) {
        res.status(400).json({ error: 'Invalid role on invitation.' });
        return;
      }

      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Server auth administration is not configured.' });
        return;
      }

      const { data: staffRow } = await admin
        .from('staff')
        .select('id, user_id, invite_token_hash, account_status, full_name, employee_code, branch_id')
        .eq('tenant_id', p.tenantId)
        .eq('id', p.staffId)
        .maybeSingle();
      if (!staffRow || staffRow.invite_token_hash !== hashInviteToken(parsed.data.token)) {
        res.status(409).json({ error: 'This invitation link has already been used or revoked.' });
        return;
      }
      if (staffRow.account_status === 'deactivated' || staffRow.account_status === 'suspended') {
        res.status(403).json({ error: 'This staff account has been suspended or deactivated by an administrator.' });
        return;
      }

      let userId: string;
      if (staffRow.user_id) {
        userId = String(staffRow.user_id);
        const { error: updErr } = await admin.auth.admin.updateUserById(userId, {
          password: parsed.data.password,
          email_confirm: true,
          ban_duration: 'none',
          user_metadata: { full_name: String(staffRow.full_name), must_change_password: false },
        });
        if (updErr) {
          res.status(500).json({ error: updErr.message });
          return;
        }
      } else {
        const { data: created, error: createErr } = await admin.auth.admin.createUser({
          email: p.email.toLowerCase(),
          password: parsed.data.password,
          email_confirm: true,
          user_metadata: {
            full_name: String(staffRow.full_name || p.fullName),
            must_change_password: false,
          },
        });
        if (createErr || !created?.user) {
          res.status(409).json({
            error: createErr?.message || 'Unable to create cashier login account.',
          });
          return;
        }
        userId = created.user.id;
      }

      await admin.from('tenant_members').upsert(
        {
          tenant_id: p.tenantId,
          user_id: userId,
          email: p.email.toLowerCase(),
          display_name: String(staffRow.full_name || p.fullName),
          role: p.role,
          branch_ids: [String(staffRow.branch_id || p.branchId)],
          status: 'active',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id,user_id' },
      );

      const updates: Record<string, unknown> = {
        user_id: userId,
        account_status: 'active',
        active: true,
        must_change_password: false,
        invite_token_hash: null,
        invite_expires_at: null,
        updated_at: new Date().toISOString(),
      };
      if (parsed.data.pin) {
        const pinCred = hashSecretScrypt(parsed.data.pin);
        updates.pin_salt = pinCred.salt;
        updates.pin_hash = pinCred.hash;
      }
      await admin.from('staff').update(updates).eq('id', p.staffId).eq('tenant_id', p.tenantId);

      await admin.from('profiles').upsert(
        {
          id: userId,
          email: p.email.toLowerCase(),
          display_name: String(staffRow.full_name || p.fullName),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' },
      );

      await writeCashierActivity(admin, {
        tenantId: p.tenantId,
        branchId: String(staffRow.branch_id || p.branchId),
        staffId: p.staffId,
        actorUid: userId,
        actorName: String(staffRow.full_name || p.fullName),
        actorRole: p.role,
        eventType: 'password_changed',
        referenceId: String(staffRow.employee_code || p.employeeCode),
        summary: 'Accepted staff invitation and set personal password.',
      });

      res.status(200).json({
        accepted: true,
        email: p.email.toLowerCase(),
        message: 'Your account is active. Sign in with your email and the password you just created.',
      });
    }),
  );

  // 10. Force password change after first login with a temporary password
  app.post(
    '/api/auth/first-login-password',
    adminLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const parsed = FirstLoginPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Choose a stronger password.' });
        return;
      }
      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required to complete password setup.' });
        return;
      }

      const userId = req.authUser!.id;
      const { error: updErr } = await admin.auth.admin.updateUserById(userId, {
        password: parsed.data.newPassword,
        user_metadata: {
          ...(req.authUser!.user_metadata || {}),
          must_change_password: false,
        },
      });
      if (updErr) {
        res.status(500).json({ error: updErr.message });
        return;
      }

      const staffUpd: Record<string, unknown> = {
        must_change_password: false,
        last_login_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (parsed.data.pin) {
        const pinCred = hashSecretScrypt(parsed.data.pin);
        staffUpd.pin_salt = pinCred.salt;
        staffUpd.pin_hash = pinCred.hash;
      }

      const { data: rows } = await admin
        .from('staff')
        .update(staffUpd)
        .eq('user_id', userId)
        .select('id, tenant_id, branch_id, full_name, role, employee_code');

      for (const row of (rows || []) as Record<string, unknown>[]) {
        await writeCashierActivity(admin, {
          tenantId: String(row.tenant_id),
          branchId: String(row.branch_id),
          staffId: String(row.id),
          actorUid: userId,
          actorName: String(row.full_name),
          actorRole: String(row.role),
          eventType: 'password_changed',
          referenceId: String(row.employee_code),
          summary: 'Replaced temporary password with personal password.',
        });
      }

      res.json({ updated: true, mustChangePassword: false });
    }),
  );
}
