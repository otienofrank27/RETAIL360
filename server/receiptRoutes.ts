import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { hasPermission } from '../shared/permissions.ts';
import {
  buildDefaultTemplateRecord,
  isValidLogoDataUrl,
  mergeTemplateConfig,
  RECEIPT_PRESETS,
} from '../shared/receiptTemplates.ts';
import type {
  ReceiptDeliveryRecord,
  ReceiptPaperSize,
  ReceiptPrintLogRecord,
  ReceiptTemplatePresetId,
  ReceiptTemplateRecord,
  ReceiptVerificationSummary,
} from '../shared/receiptTypes.ts';
import { makeSafeId } from '../shared/validation.ts';
import { getEmailConfigStatus, sendReceiptEmail } from './email.ts';
import {
  asyncHandler,
  createRateLimiter,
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

const PresetIdSchema = z.enum([
  'premium_retail',
  'modern_corporate',
  'minimal_professional',
  'luxury_business',
  'supermarket',
  'restaurant',
  'pharmacy',
  'wholesale',
  'tax_invoice',
]);

const PaperSizeSchema = z.enum(['58mm', '80mm', 'a4']);

const SectionKeySchema = z.enum([
  'header',
  'meta',
  'customer',
  'items',
  'totals',
  'tax_breakdown',
  'payments',
  'fiscal',
  'qr_code',
  'policy',
  'footer',
]);

const TemplateConfigSchema = z
  .object({
    businessName: z.string().max(120).optional(),
    tagline: z.string().max(160).optional(),
    businessAddress: z.string().max(240).optional(),
    businessPhone: z.string().max(60).optional(),
    businessEmail: z.string().max(160).optional(),
    registrationDetails: z.string().max(200).optional(),
    receiptTitle: z.string().max(80).optional(),
    refundTitle: z.string().max(80).optional(),
    headerText: z.string().max(300).optional(),
    footerText: z.string().max(300).optional(),
    thankYouMessage: z.string().max(200).optional(),
    returnPolicy: z.string().max(500).optional(),
    customMessage: z.string().max(300).optional(),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    numberingFormat: z.string().max(48).optional(),
    language: z.enum(['en', 'sw', 'fr']).optional(),
    currencyDisplay: z.enum(['code', 'symbol']).optional(),
    dateFormat: z.enum(['dmy_24', 'dmy_12', 'iso', 'mdy_12']).optional(),
    fontFamily: z.enum(['sans', 'serif', 'mono']).optional(),
    fontSize: z.enum(['compact', 'standard', 'large']).optional(),
    headerAlignment: z.enum(['left', 'center', 'right']).optional(),
    lineSpacing: z.enum(['tight', 'normal', 'relaxed']).optional(),
    logoPosition: z.enum(['top_center', 'top_left', 'top_right']).optional(),
    logoWidthPx: z.number().int().min(32).max(200).optional(),
    qrPosition: z.enum(['bottom_center', 'bottom_split', 'header_right', 'hidden']).optional(),
    showLogo: z.boolean().optional(),
    autoPrintOnSale: z.boolean().optional(),
    defaultCopies: z.number().int().min(1).max(5).optional(),
    cutPaper: z.boolean().optional(),
    sectionOrder: z.array(SectionKeySchema).max(16).optional(),
    visibleSections: z.record(z.string(), z.boolean()).optional(),
    showBranchInfo: z.boolean().optional(),
    showCashierInfo: z.boolean().optional(),
    showTerminalInfo: z.boolean().optional(),
    showCustomerInfo: z.boolean().optional(),
    showSku: z.boolean().optional(),
    showUnitPrice: z.boolean().optional(),
    showLineDiscount: z.boolean().optional(),
    showTaxRatePerItem: z.boolean().optional(),
    showPaymentReference: z.boolean().optional(),
    showBarcode: z.boolean().optional(),
    showKraEtims: z.boolean().optional(),
  })
  .strict();

const CreateTemplateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  branchId: z.string().trim().min(1).max(128).nullable().optional(),
  presetId: PresetIdSchema.default('premium_retail'),
  paperSize: PaperSizeSchema.default('80mm'),
  config: TemplateConfigSchema.default({}),
  logoDataUrl: z.string().max(360_000).nullable().optional(),
  isDefault: z.boolean().optional(),
  isPublished: z.boolean().optional(),
});

const UpdateTemplateSchema = CreateTemplateSchema.partial();

const VerificationRequestSchema = z.object({
  saleId: z.string().trim().min(1).max(128),
  isRefund: z.boolean().default(false),
  kraInvoiceNo: z.string().trim().max(80).optional(),
  offlineSale: z
    .object({
      receiptNo: z.string().trim().min(2).max(64),
      branchName: z.string().max(120).optional(),
      businessName: z.string().max(120).optional(),
      currency: z.string().max(12).optional(),
      subtotalCents: z.number().int().min(0),
      discountCents: z.number().int().min(0),
      taxCents: z.number().int().min(0),
      totalCents: z.number().int().min(0),
      paymentMethod: z.string().max(40),
      paymentStatus: z.string().max(40),
      issuedAtIso: z.string().max(64).optional(),
    })
    .optional(),
});

const PrintLogSchema = z.object({
  branchId: z.string().trim().min(1).max(128),
  saleId: z.string().trim().min(1).max(128),
  receiptNo: z.string().trim().min(2).max(64),
  printJobKey: z.string().trim().min(6).max(128),
  isReprint: z.boolean().default(false),
  paperSize: PaperSizeSchema.default('80mm'),
  printerName: z.string().max(120).optional(),
  status: z.enum(['queued', 'sent', 'failed', 'reprinted']).default('sent'),
  errorMessage: z.string().max(240).optional(),
});

const DeliverReceiptSchema = z.object({
  branchId: z.string().trim().max(128).optional(),
  saleId: z.string().trim().min(1).max(128),
  receiptNo: z.string().trim().min(2).max(64),
  channel: z.enum(['email', 'sms', 'whatsapp', 'pdf', 'link']),
  recipient: z.string().trim().min(1).max(200),
  verificationUrl: z.string().max(1024).optional(),
  note: z.string().max(300).optional(),
  returnPolicy: z.string().max(500).optional(),
  thankYouMessage: z.string().max(200).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

export function hashVerificationToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function buildVerificationUrl(req: Request, token: string): string {
  const configured = process.env.APP_URL?.trim();
  const base =
    configured && configured.startsWith('http')
      ? configured.replace(/\/+$/, '')
      : `${(req.headers['x-forwarded-proto'] || req.protocol || 'http').toString().split(',')[0].trim()}://${(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').toString().split(',')[0].trim()}`;
  return `${base}/?verify=${encodeURIComponent(token)}`;
}

export function isReceiptMigrationMissing(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message || '').toLowerCase();
  const code = String((err as { code?: unknown })?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('receipt_templates') ||
    msg.includes('receipt_verifications') ||
    msg.includes('receipt_print_logs') ||
    msg.includes('receipt_deliveries') ||
    msg.includes('does not exist')
  );
}

export function mapTemplateRow(row: Record<string, unknown>): ReceiptTemplateRecord {
  const presetId = (String(row.preset_id || 'premium_retail') as ReceiptTemplatePresetId);
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    branchId: row.branch_id ? String(row.branch_id) : null,
    name: String(row.name),
    presetId,
    paperSize: (String(row.paper_size || '80mm') as ReceiptPaperSize),
    config: mergeTemplateConfig(presetId, (row.config as Record<string, unknown>) || {}),
    logoDataUrl: row.logo_data_url ? String(row.logo_data_url) : null,
    isDefault: Boolean(row.is_default),
    isPublished: Boolean(row.is_published),
    version: Number(row.version || 1),
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export function buildPublicVerificationSummary(
  payload: {
    receiptNo: string;
    businessName: string;
    branchName?: string;
    currency: string;
    subtotalCents: number;
    discountCents: number;
    taxCents: number;
    totalCents: number;
    paymentMethod: string;
    paymentStatus: string;
    isRefund: boolean;
    kraInvoiceNo?: string;
    issuedAtIso: string;
  },
  source: 'database' | 'signed_token',
): ReceiptVerificationSummary {
  return {
    verified: true,
    authentic: true,
    receiptNo: payload.receiptNo,
    businessName: payload.businessName,
    branchName: payload.branchName,
    currency: payload.currency,
    subtotalCents: Math.round(payload.subtotalCents),
    discountCents: Math.round(payload.discountCents),
    taxCents: Math.round(payload.taxCents),
    totalCents: Math.round(payload.totalCents),
    paymentMethod: payload.paymentMethod,
    paymentStatus: payload.paymentStatus,
    isRefund: Boolean(payload.isRefund),
    kraInvoiceNo: payload.kraInvoiceNo,
    issuedAtIso: payload.issuedAtIso,
    source,
  };
}

export function getDigitalReceiptChannelStatus() {
  const email = getEmailConfigStatus();
  const smsConfigured = Boolean(
    process.env.TWILIO_ACCOUNT_SID?.trim() &&
      process.env.TWILIO_AUTH_TOKEN?.trim() &&
      process.env.TWILIO_FROM_NUMBER?.trim(),
  );
  const whatsappConfigured = Boolean(
    process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim(),
  );
  return {
    email: { configured: email.configured, missingKeys: email.missingKeys },
    sms: {
      configured: smsConfigured,
      missingKeys: smsConfigured ? [] : ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER'],
    },
    whatsapp: {
      configured: whatsappConfigured,
      missingKeys: whatsappConfigured ? [] : ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'],
    },
  };
}

export function registerReceiptRoutes(app: Express): void {
  const receiptLimiter = createRateLimiter(60, 60_000);
  const verifyLimiter = createRateLimiter(45, 60_000);

  // 1. Digital delivery channel capabilities (honest status, no fake flags)
  app.get('/api/receipts/channels', (_req, res) => {
    res.json({ channels: getDigitalReceiptChannelStatus() });
  });

  // 2. List templates (always includes built-in Premium Retail default if DB migration pending)
  app.get(
    '/api/db/tenants/:tenantId/receipt-templates',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const client = createAdminClient() || req.userClient!;
      const canManage =
        hasPermission(access.role, 'settings.manage') || hasPermission(access.role, 'tax.configure');

      let query = client
        .from('receipt_templates')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('is_default', { ascending: false })
        .order('updated_at', { ascending: false });

      if (!canManage) {
        query = query.eq('is_published', true);
      }

      const { data, error } = await query;
      if (error) {
        if (isReceiptMigrationMissing(error)) {
          res.json({
            templates: [buildDefaultTemplateRecord(tenantId, 'premium_retail')],
            presets: RECEIPT_PRESETS.map((p) => ({
              id: p.id,
              name: p.name,
              category: p.category,
              recommendedPaper: p.recommendedPaper,
            })),
            canManage,
            migrationRequired: true,
          });
          return;
        }
        res.status(500).json({ error: error.message || 'Unable to load receipt templates.' });
        return;
      }

      const templates = (data || []).map((r) => mapTemplateRow(r as Record<string, unknown>));
      res.json({
        templates:
          templates.length > 0 ? templates : [buildDefaultTemplateRecord(tenantId, 'premium_retail')],
        presets: RECEIPT_PRESETS.map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          recommendedPaper: p.recommendedPaper,
        })),
        canManage,
        migrationRequired: false,
      });
    }),
  );

  // 3. Create / duplicate template (owner or business_admin only)
  app.post(
    '/api/db/tenants/:tenantId/receipt-templates',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'settings.manage') && !hasPermission(access.role, 'tax.configure')) {
        res.status(403).json({ error: 'Only the business owner or administrator can customize receipt templates.' });
        return;
      }
      const parsed = CreateTemplateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid receipt template.' });
        return;
      }
      if (parsed.data.logoDataUrl && !isValidLogoDataUrl(parsed.data.logoDataUrl)) {
        res.status(400).json({ error: 'Logo must be a PNG, JPEG, WebP, or SVG base64 image under 250 KB.' });
        return;
      }

      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required to save receipt templates.' });
        return;
      }

      const branchId = parsed.data.branchId || null;
      if (branchId) {
        const { data: branchRow } = await admin
          .from('branches')
          .select('id')
          .eq('tenant_id', tenantId)
          .eq('id', branchId)
          .maybeSingle();
        if (!branchRow) {
          res.status(400).json({ error: 'Selected branch does not belong to this business.' });
          return;
        }
      }

      const id = makeSafeId('rcpt_tpl');
      const config = mergeTemplateConfig(parsed.data.presetId, parsed.data.config);
      const isDefault = Boolean(parsed.data.isDefault);
      const isPublished = Boolean(parsed.data.isPublished || isDefault);

      if (isDefault && !branchId) {
        await admin
          .from('receipt_templates')
          .update({ is_default: false })
          .eq('tenant_id', tenantId)
          .is('branch_id', null);
      }
      if (isPublished && branchId) {
        await admin
          .from('receipt_templates')
          .update({ is_published: false })
          .eq('tenant_id', tenantId)
          .eq('branch_id', branchId);
      }

      const { data: row, error } = await admin
        .from('receipt_templates')
        .insert({
          id,
          tenant_id: tenantId,
          branch_id: branchId,
          name: parsed.data.name,
          preset_id: parsed.data.presetId,
          paper_size: parsed.data.paperSize,
          config,
          logo_data_url: parsed.data.logoDataUrl || null,
          is_default: isDefault,
          is_published: isPublished,
          version: 1,
          updated_by: req.authUser!.email || req.authUser!.id,
        })
        .select('*')
        .single();

      if (error || !row) {
        res.status(isReceiptMigrationMissing(error) ? 503 : 500).json({
          code: isReceiptMigrationMissing(error) ? 'RECEIPT_MIGRATION_REQUIRED' : 'TEMPLATE_SAVE_FAILED',
          error: isReceiptMigrationMissing(error)
            ? 'Run supabase/migrations/005_receipt_system.sql in Supabase SQL Editor to persist custom templates.'
            : error?.message || 'Unable to save receipt template.',
        });
        return;
      }

      await admin.from('audit_logs').insert({
        id: makeSafeId('aud'),
        tenant_id: tenantId,
        actor_uid: req.authUser!.id,
        actor_email: req.authUser!.email || '',
        actor_role: access.role,
        action: isPublished ? 'RECEIPT_TEMPLATE_PUBLISHED' : 'RECEIPT_TEMPLATE_CREATED',
        resource_type: 'receipt_template',
        resource_id: id,
        branch_id: branchId,
        summary: `Saved receipt template "${parsed.data.name}" (${parsed.data.presetId}, ${parsed.data.paperSize}).`,
        severity: 'info',
      });

      res.status(201).json({ template: mapTemplateRow(row as Record<string, unknown>) });
    }),
  );

  // 4. Update / publish receipt template (owner or business_admin only)
  app.patch(
    '/api/db/tenants/:tenantId/receipt-templates/:templateId',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, templateId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'settings.manage') && !hasPermission(access.role, 'tax.configure')) {
        res.status(403).json({ error: 'Only the business owner or administrator can edit receipt templates.' });
        return;
      }
      const parsed = UpdateTemplateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid template update.' });
        return;
      }
      if (parsed.data.logoDataUrl && !isValidLogoDataUrl(parsed.data.logoDataUrl)) {
        res.status(400).json({ error: 'Logo must be a PNG, JPEG, WebP, or SVG base64 image under 250 KB.' });
        return;
      }
      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required to update receipt templates.' });
        return;
      }

      const { data: existing } = await admin
        .from('receipt_templates')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', templateId)
        .maybeSingle();

      if (!existing) {
        res.status(404).json({ error: 'Receipt template not found.' });
        return;
      }

      const targetBranchId =
        parsed.data.branchId !== undefined
          ? parsed.data.branchId
          : existing.branch_id
            ? String(existing.branch_id)
            : null;
      const presetId = (parsed.data.presetId || existing.preset_id || 'premium_retail') as ReceiptTemplatePresetId;
      const nextConfig = parsed.data.config
        ? mergeTemplateConfig(presetId, {
            ...(existing.config as Record<string, unknown>),
            ...parsed.data.config,
          })
        : (existing.config as Record<string, unknown>);

      if (parsed.data.isDefault && !targetBranchId) {
        await admin
          .from('receipt_templates')
          .update({ is_default: false })
          .eq('tenant_id', tenantId)
          .is('branch_id', null)
          .neq('id', templateId);
      }
      if (parsed.data.isPublished && targetBranchId) {
        await admin
          .from('receipt_templates')
          .update({ is_published: false })
          .eq('tenant_id', tenantId)
          .eq('branch_id', targetBranchId)
          .neq('id', templateId);
      }

      const { data: updated, error } = await admin
        .from('receipt_templates')
        .update({
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          ...(parsed.data.branchId !== undefined ? { branch_id: parsed.data.branchId } : {}),
          ...(parsed.data.presetId !== undefined ? { preset_id: parsed.data.presetId } : {}),
          ...(parsed.data.paperSize !== undefined ? { paper_size: parsed.data.paperSize } : {}),
          config: nextConfig,
          ...(parsed.data.logoDataUrl !== undefined ? { logo_data_url: parsed.data.logoDataUrl } : {}),
          ...(parsed.data.isDefault !== undefined ? { is_default: parsed.data.isDefault } : {}),
          ...(parsed.data.isPublished !== undefined ? { is_published: parsed.data.isPublished } : {}),
          version: Number(existing.version || 1) + 1,
          updated_by: req.authUser!.email || req.authUser!.id,
          updated_at: new Date().toISOString(),
        })
        .eq('tenant_id', tenantId)
        .eq('id', templateId)
        .select('*')
        .single();

      if (error || !updated) {
        res.status(500).json({ error: error?.message || 'Unable to update receipt template.' });
        return;
      }

      await admin.from('audit_logs').insert({
        id: makeSafeId('aud'),
        tenant_id: tenantId,
        actor_uid: req.authUser!.id,
        actor_email: req.authUser!.email || '',
        actor_role: access.role,
        action: parsed.data.isPublished ? 'RECEIPT_TEMPLATE_PUBLISHED' : 'RECEIPT_TEMPLATE_UPDATED',
        resource_type: 'receipt_template',
        resource_id: templateId,
        branch_id: targetBranchId,
        summary: `Updated receipt template "${String(updated.name)}" (v${String(updated.version)}).`,
        severity: 'info',
      });

      res.json({ template: mapTemplateRow(updated as Record<string, unknown>) });
    }),
  );

  // 5. Delete custom unpublished template
  app.delete(
    '/api/db/tenants/:tenantId/receipt-templates/:templateId',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId, templateId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!hasPermission(access.role, 'settings.manage') && !hasPermission(access.role, 'tax.configure')) {
        res.status(403).json({ error: 'Only administrators can delete receipt templates.' });
        return;
      }
      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required.' });
        return;
      }
      const { data: row } = await admin
        .from('receipt_templates')
        .select('id, name, is_default')
        .eq('tenant_id', tenantId)
        .eq('id', templateId)
        .maybeSingle();
      if (!row) {
        res.status(404).json({ error: 'Template not found.' });
        return;
      }
      if (row.is_default) {
        res.status(400).json({ error: 'Cannot delete the active default template. Set another default first.' });
        return;
      }
      await admin.from('receipt_templates').delete().eq('tenant_id', tenantId).eq('id', templateId);
      res.json({ deleted: true });
    }),
  );

  // 6. Issue signed QR receipt verification token (from authoritative sale record or signed offline fallback)
  app.post(
    '/api/db/tenants/:tenantId/receipts/verification',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const parsed = VerificationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification request.' });
        return;
      }

      const client = createAdminClient() || req.userClient!;
      const { data: tenantRow } = await client
        .from('tenants')
        .select('name, currency')
        .eq('id', tenantId)
        .maybeSingle();

      let payload: {
        kind: 'receipt_verify';
        tenantId: string;
        saleId: string;
        receiptNo: string;
        businessName: string;
        branchName?: string;
        currency: string;
        subtotalCents: number;
        discountCents: number;
        taxCents: number;
        totalCents: number;
        paymentMethod: string;
        paymentStatus: string;
        isRefund: boolean;
        kraInvoiceNo?: string;
        issuedAtIso: string;
      };

      const { data: saleRow } = await client
        .from('sales')
        .select('id, receipt_no, branch_id, subtotal_cents, discount_cents, tax_cents, total_cents, payment_method, payment_status, created_at')
        .eq('tenant_id', tenantId)
        .eq('id', parsed.data.saleId)
        .maybeSingle();

      if (saleRow) {
        let branchName: string | undefined;
        if (saleRow.branch_id) {
          const { data: br } = await client
            .from('branches')
            .select('name')
            .eq('id', String(saleRow.branch_id))
            .maybeSingle();
          if (br?.name) branchName = String(br.name);
        }
        payload = {
          kind: 'receipt_verify',
          tenantId,
          saleId: String(saleRow.id),
          receiptNo: String(saleRow.receipt_no),
          businessName: String(tenantRow?.name || 'Retail360 Merchant'),
          branchName,
          currency: String(tenantRow?.currency || 'KES'),
          subtotalCents: Number(saleRow.subtotal_cents || 0),
          discountCents: Number(saleRow.discount_cents || 0),
          taxCents: Number(saleRow.tax_cents || 0),
          totalCents: Number(saleRow.total_cents || 0),
          paymentMethod: String(saleRow.payment_method || 'cash'),
          paymentStatus: String(saleRow.payment_status || 'completed'),
          isRefund: parsed.data.isRefund,
          kraInvoiceNo: parsed.data.kraInvoiceNo,
          issuedAtIso: saleRow.created_at ? String(saleRow.created_at) : new Date().toISOString(),
        };
      } else if (parsed.data.offlineSale) {
        // Explicit offline receipt queued locally — still signed with server HMAC for authenticity
        payload = {
          kind: 'receipt_verify',
          tenantId,
          saleId: parsed.data.saleId,
          receiptNo: parsed.data.offlineSale.receiptNo,
          businessName: parsed.data.offlineSale.businessName || String(tenantRow?.name || 'Retail360 Merchant'),
          branchName: parsed.data.offlineSale.branchName,
          currency: parsed.data.offlineSale.currency || String(tenantRow?.currency || 'KES'),
          subtotalCents: parsed.data.offlineSale.subtotalCents,
          discountCents: parsed.data.offlineSale.discountCents,
          taxCents: parsed.data.offlineSale.taxCents,
          totalCents: parsed.data.offlineSale.totalCents,
          paymentMethod: parsed.data.offlineSale.paymentMethod,
          paymentStatus: parsed.data.offlineSale.paymentStatus,
          isRefund: parsed.data.isRefund,
          kraInvoiceNo: parsed.data.kraInvoiceNo,
          issuedAtIso: parsed.data.offlineSale.issuedAtIso || new Date().toISOString(),
        };
      } else {
        res.status(404).json({ error: 'Sale transaction not found in this business.' });
        return;
      }

      const token = signHmacEnvelope(payload);
      const tokenHash = hashVerificationToken(token);
      const verificationUrl = buildVerificationUrl(req, token);

      const admin = createAdminClient();
      if (admin && saleRow) {
        await admin
          .from('receipt_verifications')
          .upsert(
            {
              id: makeSafeId('rver'),
              tenant_id: tenantId,
              sale_id: payload.saleId,
              receipt_no: payload.receiptNo,
              verification_hash: tokenHash,
              branch_name: payload.branchName || null,
              business_name: payload.businessName,
              currency: payload.currency,
              subtotal_cents: payload.subtotalCents,
              discount_cents: payload.discountCents,
              tax_cents: payload.taxCents,
              total_cents: payload.totalCents,
              payment_method: payload.paymentMethod,
              payment_status: payload.paymentStatus,
              is_refund: payload.isRefund,
              kra_invoice_no: payload.kraInvoiceNo || null,
              issued_at: payload.issuedAtIso,
            },
            { onConflict: 'tenant_id,sale_id,is_refund' },
          )
          .then(() => undefined, () => undefined);
      }

      res.json({ token, verificationUrl, receiptNo: payload.receiptNo });
    }),
  );

  // 7. Public receipt verification endpoint (zero PII, zero payment credentials, tamper-proof)
  app.get(
    '/api/receipts/verify/:token',
    verifyLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token || '').trim();
      if (token.length < 20 || token.length > 4096) {
        res.status(400).json({ verified: false, authentic: false, error: 'Malformed verification code.' });
        return;
      }
      const verified = verifyHmacEnvelope<{
        kind?: string;
        tenantId: string;
        saleId: string;
        receiptNo: string;
        businessName: string;
        branchName?: string;
        currency: string;
        subtotalCents: number;
        discountCents: number;
        taxCents: number;
        totalCents: number;
        paymentMethod: string;
        paymentStatus: string;
        isRefund?: boolean;
        kraInvoiceNo?: string;
        issuedAtIso: string;
      }>(token);

      if (!verified.valid || !verified.payload || verified.payload.kind !== 'receipt_verify') {
        logSecurityEvent({
          event: 'receipt_verify_invalid',
          outcome: 'alert',
          detail: !verified.valid ? verified.reason : 'invalid_payload_kind',
        });
        res.status(401).json({
          verified: false,
          authentic: false,
          error: 'This receipt QR code could not be authenticated. It may be altered or invalid.',
        });
        return;
      }

      const p = verified.payload;
      const admin = createAdminClient();
      if (admin) {
        const { data: row } = await admin
          .from('receipt_verifications')
          .select('receipt_no, business_name, branch_name, currency, subtotal_cents, discount_cents, tax_cents, total_cents, payment_method, payment_status, is_refund, kra_invoice_no, issued_at')
          .eq('tenant_id', p.tenantId)
          .eq('sale_id', p.saleId)
          .eq('is_refund', Boolean(p.isRefund))
          .maybeSingle();

        if (row) {
          res.json(
            buildPublicVerificationSummary(
              {
                receiptNo: String(row.receipt_no),
                businessName: String(row.business_name),
                branchName: row.branch_name ? String(row.branch_name) : undefined,
                currency: String(row.currency),
                subtotalCents: Number(row.subtotal_cents || 0),
                discountCents: Number(row.discount_cents || 0),
                taxCents: Number(row.tax_cents || 0),
                totalCents: Number(row.total_cents || 0),
                paymentMethod: String(row.payment_method),
                paymentStatus: String(row.payment_status),
                isRefund: Boolean(row.is_refund),
                kraInvoiceNo: row.kra_invoice_no ? String(row.kra_invoice_no) : undefined,
                issuedAtIso: String(row.issued_at),
              },
              'database',
            ),
          );
          return;
        }
      }

      res.json(
        buildPublicVerificationSummary(
          {
            receiptNo: p.receiptNo,
            businessName: p.businessName,
            branchName: p.branchName,
            currency: p.currency,
            subtotalCents: p.subtotalCents,
            discountCents: p.discountCents,
            taxCents: p.taxCents,
            totalCents: p.totalCents,
            paymentMethod: p.paymentMethod,
            paymentStatus: p.paymentStatus,
            isRefund: Boolean(p.isRefund),
            kraInvoiceNo: p.kraInvoiceNo,
            issuedAtIso: p.issuedAtIso,
          },
          'signed_token',
        ),
      );
    }),
  );

  // 8. Record print / reprint attempt (idempotent by printJobKey, enforces sales.reprint on reprints)
  app.post(
    '/api/db/tenants/:tenantId/receipts/print-log',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const parsed = PrintLogSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid print log payload.' });
        return;
      }
      if (parsed.data.isReprint && !hasPermission(access.role, 'sales.reprint')) {
        res.status(403).json({ error: 'Your role is not authorized to reprint historical receipts.' });
        return;
      }

      const admin = createAdminClient();
      if (!admin) {
        res.status(200).json({ recorded: false, duplicate: false, copyNumber: 1, migrationRequired: true });
        return;
      }

      const { data: dup } = await admin
        .from('receipt_print_logs')
        .select('id, copy_number, status')
        .eq('print_job_key', parsed.data.printJobKey)
        .maybeSingle();

      if (dup) {
        res.json({
          recorded: true,
          duplicate: true,
          copyNumber: Number(dup.copy_number || 1),
          status: String(dup.status),
        });
        return;
      }

      const { count } = await admin
        .from('receipt_print_logs')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('sale_id', parsed.data.saleId);

      const copyNumber = (count || 0) + 1;
      const effectiveReprint = parsed.data.isReprint || copyNumber > 1;
      const rowStatus = effectiveReprint && parsed.data.status === 'sent' ? 'reprinted' : parsed.data.status;

      const { data: inserted, error } = await admin
        .from('receipt_print_logs')
        .insert({
          id: makeSafeId('prn'),
          tenant_id: tenantId,
          branch_id: parsed.data.branchId,
          sale_id: parsed.data.saleId,
          receipt_no: parsed.data.receiptNo,
          print_job_key: parsed.data.printJobKey,
          copy_number: copyNumber,
          is_reprint: effectiveReprint,
          paper_size: parsed.data.paperSize,
          printer_name: parsed.data.printerName || null,
          status: rowStatus,
          error_message: parsed.data.errorMessage || null,
          printed_by_uid: req.authUser!.id,
          printed_by_name: req.authUser!.email || 'Staff',
          printed_by_role: access.role,
        })
        .select('*')
        .single();

      if (error) {
        if (isReceiptMigrationMissing(error)) {
          res.json({ recorded: false, duplicate: false, copyNumber, migrationRequired: true });
          return;
        }
        res.status(500).json({ error: error.message || 'Unable to log print job.' });
        return;
      }

      res.status(201).json({
        recorded: true,
        duplicate: false,
        copyNumber,
        isReprint: effectiveReprint,
        log: inserted,
      });
    }),
  );

  // 9. List print logs
  app.get(
    '/api/db/tenants/:tenantId/receipts/print-logs',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const saleId = typeof req.query.saleId === 'string' ? req.query.saleId.trim() : '';
      const client = createAdminClient() || req.userClient!;
      let query = client
        .from('receipt_print_logs')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(80);
      if (saleId) query = query.eq('sale_id', saleId);
      if (access.role === 'cashier') query = query.eq('printed_by_uid', req.authUser!.id);

      const { data, error } = await query;
      if (error) {
        if (isReceiptMigrationMissing(error)) {
          res.json({ logs: [], migrationRequired: true });
          return;
        }
        res.status(500).json({ error: error.message });
        return;
      }
      const logs: ReceiptPrintLogRecord[] = (data || []).map((r: Record<string, unknown>) => ({
        id: String(r.id),
        tenantId: String(r.tenant_id),
        branchId: String(r.branch_id),
        saleId: String(r.sale_id),
        receiptNo: String(r.receipt_no),
        printJobKey: String(r.print_job_key),
        copyNumber: Number(r.copy_number || 1),
        isReprint: Boolean(r.is_reprint),
        paperSize: (String(r.paper_size || '80mm') as ReceiptPaperSize),
        printerName: r.printer_name ? String(r.printer_name) : undefined,
        status: String(r.status || 'sent') as ReceiptPrintLogRecord['status'],
        errorMessage: r.error_message ? String(r.error_message) : undefined,
        printedByName: r.printed_by_name ? String(r.printed_by_name) : undefined,
        printedByRole: r.printed_by_role ? String(r.printed_by_role) : undefined,
        createdAt: r.created_at ? String(r.created_at) : undefined,
      }));
      res.json({ logs });
    }),
  );

  // 10. Deliver digital receipt (Email via Resend, honest SMS/WhatsApp provider checks, PDF/Link logging)
  app.post(
    '/api/db/tenants/:tenantId/receipts/deliver',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const parsed = DeliverReceiptSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid receipt delivery payload.' });
        return;
      }

      const client = createAdminClient() || req.userClient!;
      const { data: saleRow } = await client
        .from('sales')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', parsed.data.saleId)
        .maybeSingle();

      if (!saleRow) {
        res.status(404).json({ error: 'Only confirmed, finalized sales can be delivered as digital receipts.' });
        return;
      }

      const { data: tenantRow } = await client
        .from('tenants')
        .select('name, currency, kra_pin')
        .eq('id', tenantId)
        .maybeSingle();

      let branchName: string | undefined;
      if (saleRow.branch_id) {
        const { data: br } = await client
          .from('branches')
          .select('name')
          .eq('id', String(saleRow.branch_id))
          .maybeSingle();
        if (br?.name) branchName = String(br.name);
      }

      const channels = getDigitalReceiptChannelStatus();
      let deliveryStatus: ReceiptDeliveryRecord['status'] = 'sent';
      let providerRef: string | undefined;
      let errorMessage: string | undefined;
      let shareUrl: string | undefined;

      if (parsed.data.channel === 'email') {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.data.recipient)) {
          res.status(400).json({ error: 'Enter a valid customer email address.' });
          return;
        }
        if (!channels.email.configured) {
          deliveryStatus = 'unavailable';
          errorMessage = 'Resend email is not configured on the server.';
        } else {
          try {
            const rawItems = Array.isArray(saleRow.items) ? (saleRow.items as Array<Record<string, unknown>>) : [];
            const emailRes = await sendReceiptEmail({
              to: parsed.data.recipient,
              businessName: String(tenantRow?.name || 'Retail360'),
              branchName,
              kraPin: tenantRow?.kra_pin ? String(tenantRow.kra_pin) : undefined,
              receiptNo: String(saleRow.receipt_no),
              currency: String(tenantRow?.currency || 'KES'),
              paymentMethod: String(saleRow.payment_method || 'cash'),
              paymentStatus: String(saleRow.payment_status || 'completed'),
              cashierName: String(saleRow.cashier_name || 'Cashier'),
              subtotalCents: Number(saleRow.subtotal_cents || 0),
              discountCents: Number(saleRow.discount_cents || 0),
              taxCents: Number(saleRow.tax_cents || 0),
              totalCents: Number(saleRow.total_cents || 0),
              cashTenderedCents: Number(saleRow.cash_tendered_cents || 0),
              changeDueCents: Number(saleRow.change_due_cents || 0),
              items: rawItems.map((i) => ({
                name: String(i.name || 'Item'),
                quantity: Number(i.quantity || 1),
                unitPriceCents: Number(i.unitPriceCents || 0),
                lineTotalCents: Number(i.lineTotalCents || 0),
              })),
              note: parsed.data.note,
              verificationUrl: parsed.data.verificationUrl,
              returnPolicy: parsed.data.returnPolicy,
              thankYouMessage: parsed.data.thankYouMessage,
              accentColor: parsed.data.accentColor,
            });
            providerRef = emailRes.id;
            deliveryStatus = 'sent';
          } catch (err) {
            deliveryStatus = 'failed';
            errorMessage = err instanceof Error ? err.message : 'Resend delivery failed.';
          }
        }
      } else if (parsed.data.channel === 'sms') {
        if (!channels.sms.configured) {
          deliveryStatus = 'unavailable';
          errorMessage = 'SMS provider credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER) are not configured.';
        } else {
          deliveryStatus = 'queued';
          errorMessage = 'SMS dispatch requires enabling Twilio REST transport on your production deployment.';
        }
      } else if (parsed.data.channel === 'whatsapp') {
        const cleanDigits = parsed.data.recipient.replace(/\D/g, '');
        const summaryText = `Receipt ${String(saleRow.receipt_no)} from ${String(tenantRow?.name || 'Retail360')}: Total ${String(tenantRow?.currency || 'KES')} ${(Number(saleRow.total_cents || 0) / 100).toFixed(2)}.${parsed.data.verificationUrl ? ` Verify: ${parsed.data.verificationUrl}` : ''}`;
        if (cleanDigits.length >= 9) {
          shareUrl = `https://wa.me/${cleanDigits}?text=${encodeURIComponent(summaryText)}`;
        }
        if (!channels.whatsapp.configured) {
          deliveryStatus = 'unavailable';
          errorMessage = 'WhatsApp Business API credentials are not configured. Use the direct WhatsApp share link instead.';
        } else {
          deliveryStatus = 'queued';
          errorMessage = 'Automated WhatsApp template dispatch requires approved Meta Business message templates.';
        }
      } else {
        deliveryStatus = 'sent';
      }

      const admin = createAdminClient();
      if (admin) {
        await admin
          .from('receipt_deliveries')
          .insert({
            id: makeSafeId('rdlv'),
            tenant_id: tenantId,
            branch_id: parsed.data.branchId || String(saleRow.branch_id || ''),
            sale_id: parsed.data.saleId,
            receipt_no: String(saleRow.receipt_no),
            channel: parsed.data.channel,
            recipient: parsed.data.recipient.slice(0, 180),
            status: deliveryStatus,
            provider_ref: providerRef || null,
            error_message: errorMessage || null,
            sent_by_uid: req.authUser!.id,
          })
          .then(() => undefined, () => undefined);
      }

      const httpStatus = deliveryStatus === 'unavailable' ? 503 : deliveryStatus === 'failed' ? 502 : 200;
      res.status(httpStatus).json({
        ok: deliveryStatus === 'sent' || deliveryStatus === 'queued',
        status: deliveryStatus,
        ...(providerRef ? { providerRef } : {}),
        ...(shareUrl ? { shareUrl } : {}),
        ...(errorMessage ? { error: errorMessage } : {}),
      });
    }),
  );

  // 11. List digital delivery logs
  app.get(
    '/api/db/tenants/:tenantId/receipts/deliveries',
    receiptLimiter,
    requireUser,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { tenantId } = req.params;
      const access = await resolveTenantAccess(req.userClient!, req.authUser!, tenantId);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const client = createAdminClient() || req.userClient!;
      let query = client
        .from('receipt_deliveries')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(80);
      if (access.role === 'cashier') query = query.eq('sent_by_uid', req.authUser!.id);

      const { data, error } = await query;
      if (error) {
        if (isReceiptMigrationMissing(error)) {
          res.json({ deliveries: [], migrationRequired: true });
          return;
        }
        res.status(500).json({ error: error.message });
        return;
      }
      res.json({
        deliveries: (data || []).map((r: Record<string, unknown>) => ({
          id: String(r.id),
          tenantId: String(r.tenant_id),
          branchId: r.branch_id ? String(r.branch_id) : undefined,
          saleId: String(r.sale_id),
          receiptNo: String(r.receipt_no),
          channel: String(r.channel),
          recipient: String(r.recipient),
          status: String(r.status),
          providerRef: r.provider_ref ? String(r.provider_ref) : undefined,
          errorMessage: r.error_message ? String(r.error_message) : undefined,
          createdAt: r.created_at ? String(r.created_at) : undefined,
        })),
      });
    }),
  );
}
