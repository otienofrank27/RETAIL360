CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  display_name text NOT NULL DEFAULT 'Retail360 User',
  mfa_enrolled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, display_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''), split_part(COALESCE(NEW.email, ''), '@', 1), 'Retail360 User')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

CREATE TABLE IF NOT EXISTS public.tenants (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  industry text NOT NULL,
  currency text NOT NULL DEFAULT 'KES',
  timezone text NOT NULL DEFAULT 'Africa/Nairobi',
  kra_pin text,
  tax_rate_percent numeric(5, 2) NOT NULL DEFAULT 16 CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 50),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended')),
  subscription_tier text NOT NULL DEFAULT 'growth' CHECK (subscription_tier IN ('starter', 'growth', 'enterprise')),
  modules jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_uid uuid NOT NULL REFERENCES auth.users(id),
  owner_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tenant_members (
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  display_name text NOT NULL DEFAULT '',
  role text NOT NULL,
  branch_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.branches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  code text NOT NULL,
  city text NOT NULL,
  location text,
  phone text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.staff (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_code text NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL,
  branch_id text NOT NULL REFERENCES public.branches(id),
  pin_salt text NOT NULL,
  pin_hash text NOT NULL,
  rfid_enabled boolean NOT NULL DEFAULT false,
  max_discount_pct numeric(5, 2) NOT NULL DEFAULT 0 CHECK (max_discount_pct >= 0 AND max_discount_pct <= 100),
  max_refund_cents bigint NOT NULL DEFAULT 0 CHECK (max_refund_cents >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.terminals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  device_code text NOT NULL,
  name text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('windows_10_11', 'linux', 'macos', 'web_pos')),
  credential_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_sync_at_iso text,
  registered_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.products (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  sku text NOT NULL,
  barcode text,
  name text NOT NULL,
  category text NOT NULL,
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents >= 0),
  cost_price_cents bigint NOT NULL CHECK (cost_price_cents >= 0),
  tax_rate_pct numeric(5, 2) NOT NULL DEFAULT 16 CHECK (tax_rate_pct >= 0 AND tax_rate_pct <= 50),
  unit text NOT NULL DEFAULT 'pcs',
  stock_qty integer NOT NULL DEFAULT 0,
  low_stock_threshold integer NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  batch_number text,
  expiry_date text,
  version integer NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES public.products(id),
  branch_id text NOT NULL REFERENCES public.branches(id),
  type text NOT NULL,
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0),
  unit_cost_cents bigint NOT NULL CHECK (unit_cost_cents >= 0),
  reference_id text NOT NULL,
  reason text NOT NULL,
  performed_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.customers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  name text NOT NULL,
  phone text,
  email text,
  credit_limit_cents bigint NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0),
  balance_cents bigint NOT NULL DEFAULT 0,
  loyalty_points integer NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.suppliers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  contact_name text,
  phone text,
  email text,
  kra_pin text,
  payment_terms_days integer NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0 AND payment_terms_days <= 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sales (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  receipt_no text NOT NULL,
  branch_id text NOT NULL REFERENCES public.branches(id),
  terminal_id text NOT NULL,
  cashier_staff_id text NOT NULL,
  cashier_name text NOT NULL,
  customer_id text,
  subtotal_cents bigint NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents bigint NOT NULL DEFAULT 0 CHECK (discount_cents >= 0 AND discount_cents <= subtotal_cents),
  tax_cents bigint NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents bigint NOT NULL CHECK (total_cents = subtotal_cents - discount_cents + tax_cents),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'mpesa_stk', 'card', 'split', 'credit')),
  payment_status text NOT NULL CHECK (payment_status IN ('completed', 'pending_verification', 'failed')),
  CONSTRAINT sales_external_tender_pending CHECK (
    payment_method NOT IN ('mpesa_stk', 'card') OR payment_status = 'pending_verification'
  ),
  cash_tendered_cents bigint NOT NULL DEFAULT 0 CHECK (cash_tendered_cents >= 0),
  change_due_cents bigint NOT NULL DEFAULT 0 CHECK (change_due_cents >= 0),
  override_id text,
  sync_status text NOT NULL DEFAULT 'synced' CHECK (sync_status IN ('synced', 'offline_queued')),
  idempotency_key text NOT NULL UNIQUE,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.refunds (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_id text NOT NULL REFERENCES public.sales(id),
  receipt_no text NOT NULL,
  branch_id text NOT NULL REFERENCES public.branches(id),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  reason text NOT NULL,
  requested_by_staff_id text NOT NULL,
  approved_by_staff_id text NOT NULL,
  override_id text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  category text NOT NULL,
  description text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  payee text NOT NULL,
  reference text,
  recorded_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.shifts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  terminal_id text NOT NULL,
  staff_id text NOT NULL,
  staff_name text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opening_float_cents bigint NOT NULL DEFAULT 0 CHECK (opening_float_cents >= 0),
  expected_cash_cents bigint NOT NULL DEFAULT 0,
  closing_counted_cents bigint,
  variance_cents bigint,
  opened_at_iso text NOT NULL,
  closed_at_iso text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.manager_overrides (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id),
  terminal_id text NOT NULL,
  action_type text NOT NULL,
  requested_by_staff_id text NOT NULL,
  requested_by_name text NOT NULL,
  manager_staff_id text NOT NULL,
  manager_name text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reason text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  target_ref text,
  expires_at_iso text NOT NULL,
  used boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  actor_uid uuid REFERENCES auth.users(id),
  actor_email text NOT NULL DEFAULT '',
  actor_role text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  branch_id text,
  summary text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_branches_tenant ON public.branches(tenant_id);
CREATE INDEX IF NOT EXISTS idx_staff_tenant ON public.staff(tenant_id);
CREATE INDEX IF NOT EXISTS idx_terminals_tenant ON public.terminals(tenant_id);
CREATE INDEX IF NOT EXISTS idx_products_tenant ON public.products(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customers_tenant ON public.customers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON public.suppliers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sales_tenant_created ON public.sales(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refunds_tenant_created ON public.refunds(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_created ON public.expenses(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shifts_tenant_created ON public.shifts(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_overrides_tenant_created ON public.manager_overrides(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_created ON public.audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_mov_tenant_created ON public.stock_movements(tenant_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.is_tenant_owner(p_tenant_id text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants t
    WHERE t.id = p_tenant_id AND t.owner_uid = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_tenant_member(p_tenant_id text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_members m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = auth.uid()
      AND m.status = 'active'
  ) OR public.is_tenant_owner(p_tenant_id);
$$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.terminals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manager_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles FOR SELECT USING (id = auth.uid());
DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own ON public.profiles FOR INSERT WITH CHECK (id = auth.uid());
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE USING (id = auth.uid()) WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS tenants_select_member ON public.tenants;
CREATE POLICY tenants_select_member ON public.tenants FOR SELECT USING (owner_uid = auth.uid() OR public.is_tenant_member(id));
DROP POLICY IF EXISTS tenants_insert_owner ON public.tenants;
CREATE POLICY tenants_insert_owner ON public.tenants FOR INSERT WITH CHECK (owner_uid = auth.uid());
DROP POLICY IF EXISTS tenants_update_owner ON public.tenants;
CREATE POLICY tenants_update_owner ON public.tenants FOR UPDATE USING (owner_uid = auth.uid()) WITH CHECK (owner_uid = auth.uid());

DROP POLICY IF EXISTS members_select ON public.tenant_members;
CREATE POLICY members_select ON public.tenant_members FOR SELECT USING (user_id = auth.uid() OR public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS members_insert ON public.tenant_members;
CREATE POLICY members_insert ON public.tenant_members FOR INSERT WITH CHECK (
  public.is_tenant_owner(tenant_id)
  OR (user_id = auth.uid() AND role = 'owner' AND public.is_tenant_owner(tenant_id))
);
DROP POLICY IF EXISTS members_update ON public.tenant_members;
CREATE POLICY members_update ON public.tenant_members FOR UPDATE USING (public.is_tenant_owner(tenant_id)) WITH CHECK (public.is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS branches_select ON public.branches;
CREATE POLICY branches_select ON public.branches FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS branches_insert ON public.branches;
CREATE POLICY branches_insert ON public.branches FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS branches_update ON public.branches;
CREATE POLICY branches_update ON public.branches FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS staff_select ON public.staff;
CREATE POLICY staff_select ON public.staff FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS staff_insert ON public.staff;
CREATE POLICY staff_insert ON public.staff FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS staff_update ON public.staff;
CREATE POLICY staff_update ON public.staff FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS terminals_select ON public.terminals;
CREATE POLICY terminals_select ON public.terminals FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS terminals_insert ON public.terminals;
CREATE POLICY terminals_insert ON public.terminals FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS terminals_update ON public.terminals;
CREATE POLICY terminals_update ON public.terminals FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS products_select ON public.products;
CREATE POLICY products_select ON public.products FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS products_insert ON public.products;
CREATE POLICY products_insert ON public.products FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS products_update ON public.products;
CREATE POLICY products_update ON public.products FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS customers_select ON public.customers;
CREATE POLICY customers_select ON public.customers FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS customers_insert ON public.customers;
CREATE POLICY customers_insert ON public.customers FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS customers_update ON public.customers;
CREATE POLICY customers_update ON public.customers FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS suppliers_select ON public.suppliers;
CREATE POLICY suppliers_select ON public.suppliers FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS suppliers_insert ON public.suppliers;
CREATE POLICY suppliers_insert ON public.suppliers FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS suppliers_update ON public.suppliers;
CREATE POLICY suppliers_update ON public.suppliers FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS expenses_select ON public.expenses;
CREATE POLICY expenses_select ON public.expenses FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS expenses_insert ON public.expenses;
CREATE POLICY expenses_insert ON public.expenses FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS shifts_select ON public.shifts;
CREATE POLICY shifts_select ON public.shifts FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS shifts_insert ON public.shifts;
CREATE POLICY shifts_insert ON public.shifts FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS shifts_update ON public.shifts;
CREATE POLICY shifts_update ON public.shifts FOR UPDATE USING (public.is_tenant_member(tenant_id)) WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS sales_select ON public.sales;
CREATE POLICY sales_select ON public.sales FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS sales_insert ON public.sales;
CREATE POLICY sales_insert ON public.sales FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS refunds_select ON public.refunds;
CREATE POLICY refunds_select ON public.refunds FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS refunds_insert ON public.refunds;
CREATE POLICY refunds_insert ON public.refunds FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS stock_movements_select ON public.stock_movements;
CREATE POLICY stock_movements_select ON public.stock_movements FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS stock_movements_insert ON public.stock_movements;
CREATE POLICY stock_movements_insert ON public.stock_movements FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS manager_overrides_select ON public.manager_overrides;
CREATE POLICY manager_overrides_select ON public.manager_overrides FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS manager_overrides_insert ON public.manager_overrides;
CREATE POLICY manager_overrides_insert ON public.manager_overrides FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS audit_logs_select ON public.audit_logs;
CREATE POLICY audit_logs_select ON public.audit_logs FOR SELECT USING (public.is_tenant_member(tenant_id));
DROP POLICY IF EXISTS audit_logs_insert ON public.audit_logs;
CREATE POLICY audit_logs_insert ON public.audit_logs FOR INSERT WITH CHECK (public.is_tenant_member(tenant_id));
