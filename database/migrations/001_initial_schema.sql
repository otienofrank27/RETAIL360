-- =============================================================================
-- RETAIL360 — PostgreSQL 16 Phase 1 Normalized Multi-Tenant Schema
-- Monetary columns use NUMERIC(14,2) — never floating-point types.
-- Completed financial & audit tables enforce append-only immutability triggers.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Prevent updates or deletes on immutable financial & audit tables
CREATE OR REPLACE FUNCTION enforce_immutable_record()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Records in % are immutable. Use a reversal transaction instead.', TG_TABLE_NAME;
END;
$$;

-- -----------------------------------------------------------------------------
-- IDENTITY
-- -----------------------------------------------------------------------------
CREATE TABLE tenants (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              VARCHAR(120) NOT NULL,
  industry          VARCHAR(40)  NOT NULL,
  currency          CHAR(3)      NOT NULL DEFAULT 'KES',
  timezone          VARCHAR(64)  NOT NULL DEFAULT 'Africa/Nairobi',
  kra_pin           VARCHAR(20),
  tax_rate_percent  NUMERIC(5,2) NOT NULL DEFAULT 16.00,
  status            VARCHAR(20)  NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended')),
  subscription_tier VARCHAR(20)  NOT NULL DEFAULT 'starter' CHECK (subscription_tier IN ('starter', 'growth', 'enterprise')),
  modules           JSONB        NOT NULL DEFAULT '[]'::jsonb,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           VARCHAR(200) NOT NULL UNIQUE,
  password_hash   TEXT         NOT NULL, -- Argon2id PHC string
  full_name       VARCHAR(120) NOT NULL,
  email_verified  BOOLEAN      NOT NULL DEFAULT FALSE,
  mfa_required    BOOLEAN      NOT NULL DEFAULT TRUE,
  active          BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID REFERENCES tenants(id) ON DELETE CASCADE,
  slug        VARCHAR(40) NOT NULL,
  name        VARCHAR(80) NOT NULL,
  is_system   BOOLEAN     NOT NULL DEFAULT FALSE,
  UNIQUE (tenant_id, slug)
);

CREATE TABLE permissions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(64) NOT NULL UNIQUE,
  category    VARCHAR(40) NOT NULL,
  description TEXT
);

CREATE TABLE role_permissions (
  role_id       UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE memberships (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE user_roles (
  membership_id UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  role_id       UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (membership_id, role_id)
);

CREATE TABLE sessions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash     TEXT NOT NULL UNIQUE,
  device_label   VARCHAR(120),
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE mfa_methods (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        VARCHAR(20) NOT NULL CHECK (type IN ('totp', 'webauthn')),
  secret_enc  BYTEA       NOT NULL,
  verified_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- BUSINESS & BRANCHES
-- -----------------------------------------------------------------------------
CREATE TABLE businesses (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  legal_name VARCHAR(160) NOT NULL,
  kra_pin    VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE branches (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        VARCHAR(24)  NOT NULL,
  name        VARCHAR(120) NOT NULL,
  city        VARCHAR(80)  NOT NULL,
  location    VARCHAR(180),
  phone       VARCHAR(32),
  status      VARCHAR(20)  NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE business_settings (
  tenant_id  UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  settings   JSONB       NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE tax_rates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        VARCHAR(40)  NOT NULL,
  rate_pct    NUMERIC(5,2) NOT NULL CHECK (rate_pct >= 0 AND rate_pct <= 50),
  kra_code    VARCHAR(16),
  is_default  BOOLEAN      NOT NULL DEFAULT FALSE
);

-- -----------------------------------------------------------------------------
-- PRODUCTS & INVENTORY
-- -----------------------------------------------------------------------------
CREATE TABLE categories (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name      VARCHAR(80) NOT NULL,
  UNIQUE (tenant_id, name)
);

CREATE TABLE products (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  category_id         UUID REFERENCES categories(id),
  sku                 VARCHAR(48)    NOT NULL,
  name                VARCHAR(140)   NOT NULL,
  unit                VARCHAR(24)    NOT NULL DEFAULT 'pcs',
  unit_price          NUMERIC(14,2)  NOT NULL CHECK (unit_price >= 0),
  cost_price          NUMERIC(14,2)  NOT NULL CHECK (cost_price >= 0),
  tax_rate_pct        NUMERIC(5,2)   NOT NULL DEFAULT 16.00,
  track_batch         BOOLEAN        NOT NULL DEFAULT FALSE,
  low_stock_threshold INTEGER        NOT NULL DEFAULT 10,
  version             INTEGER        NOT NULL DEFAULT 1,
  active              BOOLEAN        NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, sku),
  UNIQUE (tenant_id, id)
);

CREATE TABLE product_variants (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL,
  product_id UUID NOT NULL,
  label      VARCHAR(80) NOT NULL,
  sku        VARCHAR(48) NOT NULL,
  unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE barcodes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL,
  product_id UUID NOT NULL,
  code       VARCHAR(64) NOT NULL,
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE warehouses (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  name      VARCHAR(80) NOT NULL,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE stock_balances (
  tenant_id   UUID NOT NULL,
  branch_id   UUID NOT NULL,
  product_id  UUID NOT NULL,
  qty_on_hand NUMERIC(14,3) NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, branch_id, product_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
);

CREATE TABLE stock_movements (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES tenants(id),
  branch_id      UUID NOT NULL,
  product_id     UUID NOT NULL,
  movement_type  VARCHAR(24) NOT NULL CHECK (movement_type IN ('sale','refund','purchase_receipt','adjustment','transfer_in','transfer_out')),
  quantity_delta NUMERIC(14,3) NOT NULL CHECK (quantity_delta <> 0),
  unit_cost      NUMERIC(14,2) NOT NULL CHECK (unit_cost >= 0),
  reference_id   UUID,
  reason         VARCHAR(240) NOT NULL,
  performed_by   UUID NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE stock_transfers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES tenants(id),
  from_branch_id UUID NOT NULL,
  to_branch_id   UUID NOT NULL,
  status         VARCHAR(20) NOT NULL CHECK (status IN ('pending','in_transit','received','cancelled')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE stock_adjustments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  branch_id   UUID NOT NULL,
  product_id  UUID NOT NULL,
  delta       NUMERIC(14,3) NOT NULL,
  reason      VARCHAR(240) NOT NULL,
  override_id UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- SECURITY, TERMINALS, STAFF & OVERRIDES
-- -----------------------------------------------------------------------------
CREATE TABLE staff_credentials (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  branch_id       UUID NOT NULL,
  employee_code   VARCHAR(24)  NOT NULL,
  full_name       VARCHAR(120) NOT NULL,
  role_slug       VARCHAR(40)  NOT NULL,
  pin_hash        TEXT         NOT NULL, -- Salted Argon2id/scrypt hash; never plaintext
  rfid_uid_hash   TEXT,
  max_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  max_refund_amt   NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, employee_code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE terminal_registrations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  branch_id       UUID NOT NULL,
  device_code     VARCHAR(32) NOT NULL,
  name            VARCHAR(100) NOT NULL,
  platform        VARCHAR(24) NOT NULL,
  credential_hash TEXT NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','pending')),
  last_sync_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, device_code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE terminal_sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL,
  terminal_id UUID NOT NULL,
  staff_id    UUID NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at    TIMESTAMPTZ
);

CREATE TABLE manager_overrides (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id),
  branch_id            UUID NOT NULL,
  terminal_id          UUID NOT NULL,
  action_type          VARCHAR(40) NOT NULL,
  requested_by_staff   UUID NOT NULL,
  manager_staff_id     UUID NOT NULL,
  decision             VARCHAR(16) NOT NULL CHECK (decision IN ('approved','rejected')),
  reason               VARCHAR(240) NOT NULL,
  amount               NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  expires_at           TIMESTAMPTZ NOT NULL,
  used                 BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE override_policies (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id),
  action_type       VARCHAR(40) NOT NULL,
  ttl_seconds       INTEGER NOT NULL DEFAULT 300,
  require_reason    BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (tenant_id, action_type)
);

CREATE TABLE access_policies (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  policy_key VARCHAR(64) NOT NULL,
  rules      JSONB NOT NULL,
  UNIQUE (tenant_id, policy_key)
);

-- -----------------------------------------------------------------------------
-- SALES, CUSTOMERS, SHIFTS & PROCUREMENT
-- -----------------------------------------------------------------------------
CREATE TABLE customers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id),
  branch_id     UUID NOT NULL,
  name          VARCHAR(120) NOT NULL,
  phone         VARCHAR(32),
  email         VARCHAR(200),
  credit_limit  NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  balance       NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  loyalty_pts   INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE registers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  branch_id   UUID NOT NULL,
  terminal_id UUID NOT NULL,
  name        VARCHAR(60) NOT NULL
);

CREATE TABLE employee_shifts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  branch_id       UUID NOT NULL,
  terminal_id     UUID NOT NULL,
  staff_id        UUID NOT NULL,
  opening_float   NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  expected_cash   NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  closing_counted NUMERIC(14,2),
  variance        NUMERIC(14,2),
  status          VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at       TIMESTAMPTZ
);

CREATE TABLE cash_movements (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  shift_id   UUID NOT NULL REFERENCES employee_shifts(id),
  kind       VARCHAR(24) NOT NULL CHECK (kind IN ('float','drop','payout','sale','refund')),
  amount     NUMERIC(14,2) NOT NULL,
  reason     VARCHAR(240),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sales (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  branch_id       UUID NOT NULL,
  terminal_id     UUID NOT NULL,
  cashier_id      UUID NOT NULL,
  customer_id     UUID REFERENCES customers(id),
  receipt_no      VARCHAR(48) NOT NULL,
  subtotal        NUMERIC(14,2) NOT NULL CHECK (subtotal >= 0),
  discount_total  NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (discount_total >= 0),
  tax_total       NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (tax_total >= 0),
  grand_total     NUMERIC(14,2) NOT NULL CHECK (grand_total = subtotal - discount_total + tax_total),
  payment_method  VARCHAR(24) NOT NULL,
  payment_status  VARCHAR(28) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  override_id     UUID REFERENCES manager_overrides(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, receipt_no),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE sale_items (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL,
  sale_id    UUID NOT NULL REFERENCES sales(id),
  product_id UUID NOT NULL,
  qty        NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  discount   NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  tax        NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  line_total NUMERIC(14,2) NOT NULL
);

CREATE TABLE payments (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id),
  sale_id           UUID NOT NULL REFERENCES sales(id),
  method            VARCHAR(24) NOT NULL,
  amount            NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  provider_ref      VARCHAR(128),
  status            VARCHAR(28) NOT NULL CHECK (status IN ('paid_cash','pending_verification','verified','failed','credit_posted')),
  verified_at       TIMESTAMPTZ,
  idempotency_key   VARCHAR(128) NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE refunds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  sale_id     UUID NOT NULL REFERENCES sales(id),
  branch_id   UUID NOT NULL,
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  reason      VARCHAR(240) NOT NULL,
  override_id UUID REFERENCES manager_overrides(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE refund_items (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id UUID NOT NULL REFERENCES refunds(id),
  sale_item_id UUID NOT NULL REFERENCES sale_items(id),
  qty       NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  amount    NUMERIC(14,2) NOT NULL CHECK (amount >= 0)
);

CREATE TABLE suppliers (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id),
  name               VARCHAR(140) NOT NULL,
  contact_name       VARCHAR(120),
  phone              VARCHAR(32),
  email              VARCHAR(200),
  kra_pin            VARCHAR(20),
  payment_terms_days INTEGER NOT NULL DEFAULT 30
);

CREATE TABLE purchase_orders (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  branch_id   UUID NOT NULL,
  status      VARCHAR(24) NOT NULL DEFAULT 'draft',
  total       NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE purchase_items (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id        UUID NOT NULL,
  qty_ordered       NUMERIC(14,3) NOT NULL CHECK (qty_ordered > 0),
  unit_cost         NUMERIC(14,2) NOT NULL CHECK (unit_cost >= 0)
);

CREATE TABLE goods_receipts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id),
  received_by       UUID NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- AUDIT & SYNCHRONIZATION
-- -----------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id),
  actor_id      UUID NOT NULL,
  actor_role    VARCHAR(40) NOT NULL,
  action        VARCHAR(100) NOT NULL,
  resource_type VARCHAR(64) NOT NULL,
  resource_id   TEXT,
  summary       TEXT NOT NULL,
  severity      VARCHAR(16) NOT NULL CHECK (severity IN ('info','warning','critical')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE security_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID,
  event_type  VARCHAR(80) NOT NULL,
  ip_address  INET,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE login_attempts (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email      VARCHAR(200),
  ip_address INET,
  succeeded  BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sync_outbox (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  terminal_id     UUID NOT NULL,
  entity_type     VARCHAR(48) NOT NULL,
  entity_id       UUID NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  payload         JSONB NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'queued',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sync_inbox (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE idempotency_keys (
  key        VARCHAR(128) PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sync_conflicts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  entity_type VARCHAR(48) NOT NULL,
  entity_id   UUID NOT NULL,
  details     JSONB NOT NULL,
  resolved_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutability triggers on financial & audit ledgers
CREATE TRIGGER trg_immutable_sales BEFORE UPDATE OR DELETE ON sales FOR EACH ROW EXECUTE FUNCTION enforce_immutable_record();
CREATE TRIGGER trg_immutable_refunds BEFORE UPDATE OR DELETE ON refunds FOR EACH ROW EXECUTE FUNCTION enforce_immutable_record();
CREATE TRIGGER trg_immutable_stock_movements BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION enforce_immutable_record();
CREATE TRIGGER trg_immutable_audit_logs BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION enforce_immutable_record();
CREATE TRIGGER trg_immutable_overrides BEFORE UPDATE OR DELETE ON manager_overrides FOR EACH ROW EXECUTE FUNCTION enforce_immutable_record();
