-- Retail360 Migration 005: Enterprise POS Receipt System
-- Safe to run after 001_retail360_schema.sql, 002_email_otps.sql, 003_security_hardening.sql, 004_cashier_management.sql.
-- Run inside the Supabase SQL Editor.

-- 1. Receipt Templates (global default or branch-specific)
CREATE TABLE IF NOT EXISTS public.receipt_templates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text REFERENCES public.branches(id) ON DELETE CASCADE,
  name text NOT NULL,
  preset_id text NOT NULL DEFAULT 'premium_retail',
  paper_size text NOT NULL DEFAULT '80mm',
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  logo_data_url text,
  is_default boolean NOT NULL DEFAULT false,
  is_published boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipt_templates_paper_size_check CHECK (paper_size IN ('58mm', '80mm', 'a4')),
  CONSTRAINT receipt_templates_preset_check CHECK (preset_id IN (
    'premium_retail',
    'modern_corporate',
    'minimal_professional',
    'luxury_business',
    'supermarket',
    'restaurant',
    'pharmacy',
    'wholesale',
    'tax_invoice'
  ))
);

CREATE INDEX IF NOT EXISTS receipt_templates_tenant_idx ON public.receipt_templates(tenant_id, is_published, is_default);
CREATE INDEX IF NOT EXISTS receipt_templates_branch_idx ON public.receipt_templates(tenant_id, branch_id);

-- 2. Immutable Receipt Verification Ledger (public verification never exposes PII or credentials)
CREATE TABLE IF NOT EXISTS public.receipt_verifications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_id text NOT NULL,
  receipt_no text NOT NULL,
  verification_hash text NOT NULL UNIQUE,
  branch_name text,
  business_name text NOT NULL,
  currency text NOT NULL DEFAULT 'KES',
  subtotal_cents integer NOT NULL DEFAULT 0,
  discount_cents integer NOT NULL DEFAULT 0,
  tax_cents integer NOT NULL DEFAULT 0,
  total_cents integer NOT NULL DEFAULT 0,
  payment_method text NOT NULL,
  payment_status text NOT NULL,
  is_refund boolean NOT NULL DEFAULT false,
  kra_invoice_no text,
  issued_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipt_verifications_tenant_sale_uniq UNIQUE (tenant_id, sale_id, is_refund)
);

CREATE INDEX IF NOT EXISTS receipt_verifications_receipt_idx ON public.receipt_verifications(tenant_id, receipt_no);

-- 3. Print & Reprint Audit History (prevents duplicate jobs and tracks copy numbers)
CREATE TABLE IF NOT EXISTS public.receipt_print_logs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL,
  sale_id text NOT NULL,
  receipt_no text NOT NULL,
  print_job_key text NOT NULL UNIQUE,
  copy_number integer NOT NULL DEFAULT 1,
  is_reprint boolean NOT NULL DEFAULT false,
  paper_size text NOT NULL DEFAULT '80mm',
  printer_name text,
  status text NOT NULL DEFAULT 'sent',
  error_message text,
  printed_by_uid text,
  printed_by_name text,
  printed_by_role text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipt_print_logs_status_check CHECK (status IN ('queued', 'sent', 'failed', 'reprinted'))
);

CREATE INDEX IF NOT EXISTS receipt_print_logs_tenant_sale_idx ON public.receipt_print_logs(tenant_id, sale_id, created_at DESC);

-- 4. Digital Receipt Delivery Ledger (Email / SMS / WhatsApp / PDF / Link)
CREATE TABLE IF NOT EXISTS public.receipt_deliveries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text,
  sale_id text NOT NULL,
  receipt_no text NOT NULL,
  channel text NOT NULL,
  recipient text NOT NULL,
  status text NOT NULL,
  provider_ref text,
  error_message text,
  sent_by_uid text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipt_deliveries_channel_check CHECK (channel IN ('email', 'sms', 'whatsapp', 'pdf', 'link')),
  CONSTRAINT receipt_deliveries_status_check CHECK (status IN ('sent', 'queued', 'failed', 'unavailable'))
);

CREATE INDEX IF NOT EXISTS receipt_deliveries_tenant_sale_idx ON public.receipt_deliveries(tenant_id, sale_id, created_at DESC);

-- 5. Unique receipt number guard per tenant (when not already enforced)
CREATE UNIQUE INDEX IF NOT EXISTS sales_tenant_receipt_no_uniq
  ON public.sales(tenant_id, receipt_no);

-- 6. Row-Level Security Policies
ALTER TABLE public.receipt_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipt_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipt_print_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipt_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS receipt_templates_read ON public.receipt_templates;
CREATE POLICY receipt_templates_read ON public.receipt_templates
  FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    AND (is_published = true OR public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager']))
  );

DROP POLICY IF EXISTS receipt_templates_write ON public.receipt_templates;
CREATE POLICY receipt_templates_write ON public.receipt_templates
  FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));

DROP POLICY IF EXISTS receipt_verifications_read ON public.receipt_verifications;
CREATE POLICY receipt_verifications_read ON public.receipt_verifications
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS receipt_print_logs_read ON public.receipt_print_logs;
CREATE POLICY receipt_print_logs_read ON public.receipt_print_logs
  FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    AND (
      public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'auditor', 'accountant'])
      OR printed_by_uid = auth.uid()
    )
  );

DROP POLICY IF EXISTS receipt_print_logs_insert ON public.receipt_print_logs;
CREATE POLICY receipt_print_logs_insert ON public.receipt_print_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS receipt_deliveries_read ON public.receipt_deliveries;
CREATE POLICY receipt_deliveries_read ON public.receipt_deliveries
  FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    AND (
      public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'auditor', 'accountant'])
      OR sent_by_uid = auth.uid()
    )
  );

DROP POLICY IF EXISTS receipt_deliveries_insert ON public.receipt_deliveries;
CREATE POLICY receipt_deliveries_insert ON public.receipt_deliveries
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id));
