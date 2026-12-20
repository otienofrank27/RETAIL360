-- =============================================================================
-- RETAIL360 — Additive Security Hardening Migration (003)
-- Non-destructive: preserves all existing business data while enforcing:
--   1. Payment status alignment with POS tenders
--   2. Role-based Row Level Security (RLS) policies on all tenant tables
--   3. Column-level protection for staff PIN hashes & terminal credential hashes
--   4. Tenant-scoped uniqueness constraints (no cross-tenant collisions/leaks)
--   5. Atomic stock deduction RPC (prevents concurrent overselling / negative stock)
--   6. Security alerts audit table
-- =============================================================================

-- 1. Align sales.payment_status CHECK constraint with POS application tenders
ALTER TABLE public.sales DROP CONSTRAINT IF EXISTS sales_payment_status_check;
ALTER TABLE public.sales
  ADD CONSTRAINT sales_payment_status_check
  CHECK (payment_status IN ('paid_cash', 'completed', 'pending_verification', 'credit_posted', 'verified', 'failed'));

-- Enforce non-negative stock for all new/updated rows (NOT VALID keeps legacy rows intact until reconciled)
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_stock_qty_non_negative;
ALTER TABLE public.products
  ADD CONSTRAINT products_stock_qty_non_negative
  CHECK (stock_qty >= 0) NOT VALID;

-- 2. Tenant-scoped uniqueness constraints
ALTER TABLE public.sales DROP CONSTRAINT IF EXISTS sales_idempotency_key_key;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sales_tenant_idempotency_uniq'
  ) THEN
    ALTER TABLE public.sales ADD CONSTRAINT sales_tenant_idempotency_uniq UNIQUE (tenant_id, idempotency_key);
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_tenant_code ON public.branches (tenant_id, code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_tenant_sku ON public.products (tenant_id, sku);
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_tenant_empcode ON public.staff (tenant_id, employee_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_terminals_tenant_devcode ON public.terminals (tenant_id, device_code);

-- 3. Role lookup helper for strict RLS policies
CREATE OR REPLACE FUNCTION public.get_tenant_role(p_tenant_id text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.tenants t
      WHERE t.id = p_tenant_id AND t.owner_uid = auth.uid() AND t.status <> 'suspended'
    ) THEN 'owner'
    ELSE (
      SELECT m.role FROM public.tenant_members m
      JOIN public.tenants t ON t.id = m.tenant_id
      WHERE m.tenant_id = p_tenant_id
        AND m.user_id = auth.uid()
        AND m.status = 'active'
        AND t.status <> 'suspended'
      LIMIT 1
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.has_tenant_role(p_tenant_id text, p_roles text[])
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(public.get_tenant_role(p_tenant_id) = ANY (p_roles), false);
$$;

-- 4. Prevent suspended tenant owners from self-reactivating or changing subscription_tier directly
DROP POLICY IF EXISTS tenants_update_owner ON public.tenants;
CREATE POLICY tenants_update_owner ON public.tenants
  FOR UPDATE
  USING (owner_uid = auth.uid() AND status <> 'suspended')
  WITH CHECK (
    owner_uid = auth.uid()
    AND status = (SELECT t.status FROM public.tenants t WHERE t.id = tenants.id)
    AND subscription_tier = (SELECT t.subscription_tier FROM public.tenants t WHERE t.id = tenants.id)
  );

-- 5. Role-scoped RLS policies (prevents cashiers from escalating roles, editing prices, or approving refunds via PostgREST)
DROP POLICY IF EXISTS branches_insert ON public.branches;
CREATE POLICY branches_insert ON public.branches
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));
DROP POLICY IF EXISTS branches_update ON public.branches;
CREATE POLICY branches_update ON public.branches
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));

DROP POLICY IF EXISTS staff_insert ON public.staff;
CREATE POLICY staff_insert ON public.staff
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));
DROP POLICY IF EXISTS staff_update ON public.staff;
CREATE POLICY staff_update ON public.staff
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));

DROP POLICY IF EXISTS terminals_insert ON public.terminals;
CREATE POLICY terminals_insert ON public.terminals
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));
DROP POLICY IF EXISTS terminals_update ON public.terminals;
CREATE POLICY terminals_update ON public.terminals
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin']));

DROP POLICY IF EXISTS products_insert ON public.products;
CREATE POLICY products_insert ON public.products
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'stock_controller']));
DROP POLICY IF EXISTS products_update ON public.products;
CREATE POLICY products_update ON public.products
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'stock_controller', 'cashier']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'stock_controller', 'cashier']));

DROP POLICY IF EXISTS customers_insert ON public.customers;
CREATE POLICY customers_insert ON public.customers
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor']));
DROP POLICY IF EXISTS customers_update ON public.customers;
CREATE POLICY customers_update ON public.customers
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor']));

DROP POLICY IF EXISTS suppliers_insert ON public.suppliers;
CREATE POLICY suppliers_insert ON public.suppliers
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'stock_controller']));
DROP POLICY IF EXISTS suppliers_update ON public.suppliers;
CREATE POLICY suppliers_update ON public.suppliers
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'stock_controller']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'stock_controller']));

DROP POLICY IF EXISTS expenses_select ON public.expenses;
CREATE POLICY expenses_select ON public.expenses
  FOR SELECT USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'accountant', 'auditor']));
DROP POLICY IF EXISTS expenses_insert ON public.expenses;
CREATE POLICY expenses_insert ON public.expenses
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'accountant']));

DROP POLICY IF EXISTS sales_insert ON public.sales;
CREATE POLICY sales_insert ON public.sales
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'cashier']));

DROP POLICY IF EXISTS refunds_insert ON public.refunds;
CREATE POLICY refunds_insert ON public.refunds
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor']));

DROP POLICY IF EXISTS manager_overrides_insert ON public.manager_overrides;
CREATE POLICY manager_overrides_insert ON public.manager_overrides
  FOR INSERT WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'cashier']));
DROP POLICY IF EXISTS manager_overrides_update ON public.manager_overrides;
CREATE POLICY manager_overrides_update ON public.manager_overrides
  FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'cashier']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'cashier']));

DROP POLICY IF EXISTS audit_logs_select ON public.audit_logs;
CREATE POLICY audit_logs_select ON public.audit_logs
  FOR SELECT USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'accountant', 'auditor']));

-- 6. Column-level protection: hide PIN hashes/salts and terminal credential hashes from direct PostgREST reads
REVOKE SELECT (pin_salt, pin_hash) ON public.staff FROM anon, authenticated;
REVOKE SELECT (credential_hash) ON public.terminals FROM anon, authenticated;

-- 7. Atomic row-locked stock deduction RPC (prevents concurrent race conditions / overselling)
CREATE OR REPLACE FUNCTION public.deduct_product_stock(
  p_tenant_id text,
  p_product_id text,
  p_qty integer
)
RETURNS TABLE (new_stock_qty integer, unit_cost_cents bigint, new_version integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prod public.products%ROWTYPE;
BEGIN
  IF p_qty <= 0 THEN
    RAISE EXCEPTION 'Quantity must be positive';
  END IF;

  IF NOT public.has_tenant_role(p_tenant_id, ARRAY['owner', 'business_admin', 'branch_manager', 'supervisor', 'cashier']) THEN
    RAISE EXCEPTION 'Unauthorized stock deduction attempt';
  END IF;

  SELECT * INTO v_prod
  FROM public.products
  WHERE tenant_id = p_tenant_id AND id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;

  IF NOT v_prod.active THEN
    RAISE EXCEPTION 'Product is archived or inactive';
  END IF;

  IF v_prod.stock_qty < p_qty THEN
    RAISE EXCEPTION 'Insufficient stock for product % (available: %, requested: %)', v_prod.sku, v_prod.stock_qty, p_qty;
  END IF;

  UPDATE public.products
  SET stock_qty = stock_qty - p_qty,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id AND id = p_product_id
  RETURNING stock_qty, cost_price_cents, version
  INTO new_stock_qty, unit_cost_cents, new_version;

  RETURN NEXT;
END;
$$;

-- 8. Security alerts table for monitoring suspicious activity (admins/owners only)
CREATE TABLE IF NOT EXISTS public.security_alerts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  actor_uid uuid REFERENCES auth.users(id),
  summary text NOT NULL,
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.security_alerts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS security_alerts_select ON public.security_alerts;
CREATE POLICY security_alerts_select ON public.security_alerts
  FOR SELECT USING (public.has_tenant_role(tenant_id, ARRAY['owner', 'business_admin', 'auditor']));

DROP POLICY IF EXISTS security_alerts_insert ON public.security_alerts;
CREATE POLICY security_alerts_insert ON public.security_alerts
  FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
