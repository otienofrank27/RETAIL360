-- =============================================================================
-- RETAIL360 — Cashier Management, Independent Accounts & Shift Tracking (004)
-- Additive and non-destructive: preserves all existing business data.
-- Run this migration in the Supabase SQL Editor after 001, 002, and 003.
-- =============================================================================

-- 1. Extend public.staff to link independent login accounts, lifecycle status,
--    hashed invitation tokens, and mandatory first-login password change.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active'
    CHECK (account_status IN ('invited', 'active', 'suspended', 'deactivated')),
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS invite_token_hash text,
  ADD COLUMN IF NOT EXISTS invite_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS custom_permissions jsonb,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz;

-- Allow inviting cashiers before they set a quick-switch POS PIN (nullable fallback not breaking old rows)
ALTER TABLE public.staff
  ALTER COLUMN pin_salt SET DEFAULT '',
  ALTER COLUMN pin_hash SET DEFAULT '';

-- Enforce per-tenant uniqueness for email, linked auth user, and employee code (case-insensitive)
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_tenant_email_uniq
  ON public.staff (tenant_id, lower(email))
  WHERE email IS NOT NULL AND btrim(email) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_tenant_user_uniq
  ON public.staff (tenant_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_tenant_empcode_upper_uniq
  ON public.staff (tenant_id, upper(employee_code));

-- Allow tenant_members to store 'deactivated' alongside 'active', 'invited', 'suspended'
ALTER TABLE public.tenant_members DROP CONSTRAINT IF EXISTS tenant_members_status_check;
ALTER TABLE public.tenant_members
  ADD CONSTRAINT tenant_members_status_check
  CHECK (status IN ('active', 'invited', 'suspended', 'deactivated'));

-- 2. Extend public.shifts with server-calculated tender breakdowns and notes
ALTER TABLE public.shifts
  ADD COLUMN IF NOT EXISTS total_cash_sales_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_digital_sales_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_credit_sales_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_refunds_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS transaction_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS notes text;

-- 3. Dedicated cashier & staff activity tracking table
CREATE TABLE IF NOT EXISTS public.cashier_activity_logs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  staff_id text REFERENCES public.staff(id) ON DELETE SET NULL,
  actor_uid uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT '',
  actor_role text NOT NULL DEFAULT '',
  event_type text NOT NULL CHECK (event_type IN (
    'sale_completed',
    'payment_recorded',
    'refund_issued',
    'discount_applied',
    'sale_cancelled',
    'sale_voided',
    'drawer_opened',
    'shift_opened',
    'shift_closed',
    'cashier_invited',
    'cashier_created',
    'cashier_updated',
    'cashier_suspended',
    'cashier_reactivated',
    'cashier_deactivated',
    'access_reset',
    'password_changed'
  )),
  reference_id text,
  amount_cents bigint NOT NULL DEFAULT 0,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cashier_activity_tenant_created
  ON public.cashier_activity_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cashier_activity_staff_created
  ON public.cashier_activity_logs (tenant_id, staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cashier_activity_branch_created
  ON public.cashier_activity_logs (tenant_id, branch_id, created_at DESC);

ALTER TABLE public.cashier_activity_logs ENABLE ROW LEVEL SECURITY;

-- 4. Column-level protection: never expose hashed PINs or invite tokens to browser PostgREST clients
REVOKE SELECT (pin_salt, pin_hash, invite_token_hash) ON public.staff FROM anon, authenticated;

-- 5. Helper: check whether current user belongs to a given branch (owner/admin have all branches)
CREATE OR REPLACE FUNCTION public.has_branch_access(p_tenant_id text, p_branch_id text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN public.has_tenant_role(p_tenant_id, ARRAY['owner', 'business_admin', 'accountant', 'auditor']) THEN true
    ELSE EXISTS (
      SELECT 1 FROM public.tenant_members m
      WHERE m.tenant_id = p_tenant_id
        AND m.user_id = auth.uid()
        AND m.status = 'active'
        AND (
          jsonb_array_length(COALESCE(m.branch_ids, '[]'::jsonb)) = 0
          OR m.branch_ids ? p_branch_id
        )
    )
  END;
$$;

-- 6. Tighter RLS policies for cashier/branch isolation
DROP POLICY IF EXISTS sales_select ON public.sales;
CREATE POLICY sales_select ON public.sales
  FOR SELECT USING (
    public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'accountant', 'auditor'])
    OR (
      public.has_tenant_role(tenant_id, ARRAY['branch_manager', 'supervisor'])
      AND public.has_branch_access(tenant_id, branch_id)
    )
    OR (
      public.has_tenant_role(tenant_id, ARRAY['cashier'])
      AND public.has_branch_access(tenant_id, branch_id)
      AND created_by = auth.uid()
    )
  );

DROP POLICY IF EXISTS shifts_select ON public.shifts;
CREATE POLICY shifts_select ON public.shifts
  FOR SELECT USING (
    public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'accountant', 'auditor'])
    OR (
      public.has_tenant_role(tenant_id, ARRAY['branch_manager', 'supervisor'])
      AND public.has_branch_access(tenant_id, branch_id)
    )
    OR (
      public.has_tenant_role(tenant_id, ARRAY['cashier'])
      AND EXISTS (
        SELECT 1 FROM public.staff s
        WHERE s.id = shifts.staff_id
          AND s.tenant_id = shifts.tenant_id
          AND s.user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS staff_select ON public.staff;
CREATE POLICY staff_select ON public.staff
  FOR SELECT USING (
    public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'accountant', 'auditor'])
    OR user_id = auth.uid()
  );

DROP POLICY IF EXISTS cashier_activity_select ON public.cashier_activity_logs;
CREATE POLICY cashier_activity_select ON public.cashier_activity_logs
  FOR SELECT USING (
    public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'auditor'])
    OR (
      public.has_tenant_role(tenant_id, ARRAY['branch_manager', 'supervisor'])
      AND public.has_branch_access(tenant_id, branch_id)
    )
    OR actor_uid = auth.uid()
  );

DROP POLICY IF EXISTS cashier_activity_insert ON public.cashier_activity_logs;
CREATE POLICY cashier_activity_insert ON public.cashier_activity_logs
  FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
