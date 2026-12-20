-- =============================================================================
-- RETAIL360 — PostgreSQL Row-Level Security (RLS) Tenant Isolation Policies
-- Application backend sets transaction-scoped context:
--   SELECT set_config('app.current_tenant_id', $1, true);
--   SELECT set_config('app.current_branch_id', $2, true);
-- =============================================================================

ALTER TABLE branches               ENABLE ROW LEVEL SECURITY;
ALTER TABLE products               ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_balances         ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements        ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers              ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers              ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_credentials      ENABLE ROW LEVEL SECURITY;
ALTER TABLE terminal_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds                ENABLE ROW LEVEL SECURITY;
ALTER TABLE manager_overrides      ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs             ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'branches','products','stock_balances','stock_movements','customers',
    'suppliers','staff_credentials','terminal_registrations','sales',
    'refunds','manager_overrides','audit_logs'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%s ON %I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%s ON %I USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid);',
      tbl, tbl
    );
  END LOOP;
END;
$$;
