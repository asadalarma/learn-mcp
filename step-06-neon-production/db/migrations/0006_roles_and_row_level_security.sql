-- 0006: least privilege + row-level security.
--
-- TWO ROLES
--   owner role      runs migrations (it owns the tables). On Neon it has BYPASSRLS.
--   stockroom_app   the group role the Worker's login role belongs to. It can read the
--                   business tables, insert orders and order items, and NOTHING else:
--                   no schema changes, no UPDATE, no DELETE, no TRUNCATE, no BYPASSRLS.
-- The login role is created by scripts/create-connector-role.mjs (a password must never
-- live in a migration) and added to stockroom_app.
--
-- ROW-LEVEL SECURITY
--   Every table with an org_id: ENABLE + FORCE row level security, and one policy for
--   stockroom_app. USING hides other companies' rows from reads, updates and deletes.
--   WITH CHECK refuses to write a row for another company. current_setting(..., true)
--   returns NULL when no company is set, and org_id = NULL is never true, so a query
--   with no company FAILS CLOSED and sees nothing.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

REVOKE ALL ON SCHEMA public, staging FROM PUBLIC;
GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM stockroom_app;
GRANT SELECT ON categories, customers, products, orders, order_items TO stockroom_app;
GRANT INSERT ON orders, order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;         -- compare_designs reads the spreadsheet
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO stockroom_app; -- new order ids

-- Row-level security does NOT cover TRUNCATE, so remove that right from everyone.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.categories', 'public.customers', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_lines_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL TO stockroom_app '
      || 'USING (org_id = current_setting(''app.tenant_id'', true)) '
      || 'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;
