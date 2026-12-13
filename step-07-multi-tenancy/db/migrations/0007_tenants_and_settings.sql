-- 0007: the tenant registry and per-company settings.
--
-- tenants          which isolation tier a company is on, and (for the enterprise tier) which
--                  Hyperdrive binding reaches its dedicated database. A company with no row
--                  is on the shared tier. Rows are written by the operator (the owner role,
--                  npm run register-tenant), never by tools: the connector can only READ the
--                  row for the company it is acting for.
-- company_settings  currency, fiscal year start and a sales threshold, one row per company.
--
-- This migration runs on EVERY tenant database (the shared one and each dedicated one), so
-- both always have the same tables, grants and row-level security.

CREATE TABLE tenants (
  org_id     text PRIMARY KEY,
  tier       text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'enterprise')),
  -- Only a name from a fixed list in the Worker's code is ever used (see src/router.ts).
  db_binding text CHECK (db_binding IS NULL OR db_binding ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'enterprise') = (db_binding IS NOT NULL))
);

CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12,2) NOT NULL DEFAULT 1000 CHECK (sales_threshold >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, stockroom_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.tenants', 'public.company_settings'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL TO stockroom_app '
      || 'USING (org_id = current_setting(''app.tenant_id'', true)) '
      || 'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;
