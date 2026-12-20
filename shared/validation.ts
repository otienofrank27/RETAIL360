import { z } from 'zod';

export const safeIdRegex = /^[a-zA-Z0-9_-]+$/;
export const codeRegex = /^[A-Z0-9_-]+$/;

export const SafeIdSchema = z.string().min(1).max(128).regex(safeIdRegex, 'Invalid identifier characters.');

export const CreateTenantSchema = z.object({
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
  currency: z.string().trim().length(3).regex(/^[A-Z]{3}$/).default('KES'),
  timezone: z.string().trim().min(3).max(64).default('Africa/Nairobi'),
  kraPin: z.string().trim().max(20).optional(),
  taxRatePercent: z.number().min(0).max(50).default(16),
  subscriptionTier: z.enum(['starter', 'growth', 'enterprise']).default('starter'),
});

export const PinHashRequestSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.'),
});

export const PinVerifyRequestSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits.'),
  salt: z.string().min(16).max(128),
  hash: z.string().min(32).max(256),
});

export const MpesaStkRequestSchema = z.object({
  tenantId: SafeIdSchema,
  saleId: SafeIdSchema,
  phoneNumber: z.string().regex(/^254\d{9}$/, 'Phone must be in format 2547XXXXXXXX.'),
  amountKes: z.number().positive().max(150000),
  accountReference: z.string().trim().min(2).max(32),
});

export const KraInvoiceRequestSchema = z.object({
  tenantId: SafeIdSchema,
  saleId: SafeIdSchema,
  receiptNo: z.string().trim().min(4).max(48),
  totalCents: z.number().int().positive(),
  taxCents: z.number().int().nonnegative(),
  customerKraPin: z.string().trim().max(20).optional(),
});

export const OfflineEnvelopeRequestSchema = z.object({
  tenantId: SafeIdSchema,
  branchId: SafeIdSchema,
  terminalId: SafeIdSchema,
  staffId: SafeIdSchema,
  role: z.string().min(2).max(40),
  ttlHours: z.number().int().min(1).max(72).default(12),
});

export const TenantRoleSchema = z.enum([
  'owner',
  'business_admin',
  'branch_manager',
  'supervisor',
  'cashier',
  'stock_controller',
  'accountant',
  'auditor',
]);

export const OverrideActionTypeSchema = z.enum([
  'refund',
  'custom_discount',
  'price_override',
  'drawer_open',
  'cancel_sale',
  'stock_adjustment',
  'cash_reconciliation',
]);

export const StrongPasswordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters long.')
  .max(160)
  .refine((val) => {
    let score = 1; // length >= 10 already satisfied
    if (/[A-Z]/.test(val)) score += 1;
    if (/[a-z]/.test(val)) score += 1;
    if (/\d/.test(val)) score += 1;
    if (/[^A-Za-z0-9]/.test(val)) score += 1;
    return score >= 4;
  }, 'Use at least 10 characters with mixed case, a number, and a symbol.');

export function makeSafeId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${random}`;
}
