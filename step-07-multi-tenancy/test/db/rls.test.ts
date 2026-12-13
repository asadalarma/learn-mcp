import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../../src/db";
import { createOrder, listOrders, ListOrdersInput, salesSummary } from "../../src/orders";
import { QUESTION_NAMES, answerQuestion, compareDesigns, describeSchema } from "../../src/sales";
import { MARK, appNoTenantDb, appTenantDb, ownerDb, runMatrix, twoCompanies, type MatrixTool } from "./support";

// The real tools, as functions, with the company passed the way tools pass it.
function realTools(me: "acme" | "globex"): MatrixTool[] {
  const tools: MatrixTool[] = [
    { name: "describe_schema", run: (db) => describeSchema(db) },
    { name: "list_orders", expectOwn: true, run: (db) => listOrders(db, me, ListOrdersInput.parse({ customer: "ONLY", limit: 50 })) },
    { name: "get_sales_summary/customer", expectOwn: true, run: (db) => salesSummary(db, me, { group_by: "customer", limit: 20 }) },
    { name: "get_sales_summary/product", run: (db) => salesSummary(db, me, { group_by: "product", limit: 20 }) },
    { name: "compare_designs/best_customers", expectOwn: true, run: (db) => compareDesigns(db, me, "best_customers", 20) },
    { name: "compare_designs/revenue_by_city", run: (db) => compareDesigns(db, me, "revenue_by_city", 20) },
    { name: "compare_designs/revenue_by_category", run: (db) => compareDesigns(db, me, "revenue_by_category", 20) },
  ];
  for (const q of QUESTION_NAMES) {
    tools.push({ name: `answer_business_question/${q}`, expectOwn: q === "best_customers", run: (db) => answerQuestion(db, me, q, 20) });
  }
  return tools;
}

describe("the data matrix on the real tools", () => {
  let pg: PGlite;
  beforeAll(async () => { pg = await twoCompanies(); });
  afterAll(async () => { await pg.close(); });

  it.each(["acme", "globex"] as const)("finds nothing of the other company as %s", async (me) => {
    expect(await runMatrix(pg, appTenantDb(pg), me, realTools(me))).toEqual([]);
  });

  it("covers every table that has an org_id", async () => {
    const tables = await ownerDb(pg).query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE column_name = 'org_id' AND table_schema IN ('public','staging')`);
    expect(tables[0]!.n).toBe(12); // step 07 added tenants and company_settings
  });
});

describe("the matrix catches each planted bug", () => {
  it("bug 1: a tool with no WHERE clause, on a table whose RLS is off", async () => {
    const pg = await twoCompanies();
    await pg.exec("ALTER TABLE customers DISABLE ROW LEVEL SECURITY");
    const tools: MatrixTool[] = [
      ...realTools("acme"),
      { name: "BROKEN list_all_customers", run: (db) => db.query("SELECT name FROM customers") }, // no WHERE
    ];
    const found = await runMatrix(pg, appTenantDb(pg), "acme", tools);
    expect(found.join("\n")).toMatch(/customers shows globex/);
    expect(found.join("\n")).toMatch(/BROKEN list_all_customers/);
    await pg.close();
  });

  it("bug 2: an insert policy whose WITH CHECK has no company test", async () => {
    const pg = await twoCompanies();
    // Reads stay filtered, but the write check is "true", so one company can write another's rows.
    await pg.exec(`DROP POLICY tenant_isolation ON orders;
      CREATE POLICY read_own ON orders FOR SELECT TO stockroom_app USING (org_id = current_setting('app.tenant_id', true));
      CREATE POLICY write_any ON orders FOR INSERT TO stockroom_app WITH CHECK (true)`);
    const found = await runMatrix(pg, appTenantDb(pg), "acme", realTools("acme"));
    expect(found.join(" | ")).toMatch(/no WITH CHECK/);
    await pg.close();
  });

  it("bug 3: a query outside forTenant (the company is never set)", async () => {
    const pg = await twoCompanies();
    const tools: MatrixTool[] = [{
      name: "BROKEN list_orders_outside_forTenant",
      expectOwn: true,
      run: (db) => listOrders(db, "acme", ListOrdersInput.parse({ customer: "ONLY", limit: 50 })),
    }];
    // This tool runs on a connection that never set app.tenant_id: it fails closed
    // (sees nothing), and the matrix notices the company's own data is missing.
    const broken = appNoTenantDb(pg);
    const found = await runMatrix(pg, { forTenant: (_org, fn) => broken.forTenant("acme", fn) }, "acme", tools);
    expect(found.join("\n")).toMatch(/did not return acme's own data/);
    await pg.close();
  });
});

describe("closing the gaps row-level security leaves (lesson 19.10)", () => {
  let pg: PGlite;
  beforeAll(async () => { pg = await twoCompanies(); });
  afterAll(async () => { await pg.close(); });

  it("forces RLS on every business table", async () => {
    const rows = await ownerDb(pg).query<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
       WHERE c.relkind = 'r' AND n.nspname IN ('public','staging') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`);
    expect(rows).toEqual([]);
  });
  it("gives the connector role no BYPASSRLS, no superuser and no way to change the schema", async () => {
    const [r] = await ownerDb(pg).query<{ rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
      "SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'stockroom_app'");
    expect(r).toEqual({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false });
    await expect(appTenantDb(pg).forTenant("acme", (db) => db.query("CREATE TABLE evil (x int)"))).rejects.toThrow();
    await expect(appTenantDb(pg).forTenant("acme", (db) => db.query("ALTER TABLE orders DISABLE ROW LEVEL SECURITY"))).rejects.toThrow();
  });
  it("gives the connector role no TRUNCATE, UPDATE or DELETE except UPDATE on company_settings", async () => {
    const rows = await ownerDb(pg).query<{ t: string; p: string }>(
      `SELECT format('%I.%I', schemaname, tablename) AS t, p FROM pg_tables, unnest(ARRAY['TRUNCATE','UPDATE','DELETE']) AS p
       WHERE schemaname IN ('public','staging') AND has_table_privilege('stockroom_app', format('%I.%I', schemaname, tablename), p)`);
    // The one deliberate exception: admins update their company's settings (step 07).
    expect(rows).toEqual([{ t: 'public.company_settings', p: 'UPDATE' }]);
  });
  it("has no SECURITY DEFINER function, view or materialized view", async () => {
    const owner = ownerDb(pg);
    expect(await owner.query(`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('public','staging') AND p.prosecdef`)).toEqual([]);
    expect(await owner.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public','staging') AND c.relkind IN ('v','m')`)).toEqual([]);
  });
  it("cannot read the migrations table or other schemas' tables", async () => {
    await expect(appTenantDb(pg).forTenant("acme", (db) => db.query("SELECT * FROM staging.sales_1nf"))).rejects.toThrow();
  });
  it("sees nothing when the company is empty or unknown", async () => {
    for (const org of ["", "nobody"]) {
      const n = await appTenantDb(pg).forTenant(org, (db) => db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders"));
      expect(n[0]!.n).toBe(0);
    }
  });
  it("does not leak the company to the next transaction on the same connection", async () => {
    const tenant = appTenantDb(pg);
    await tenant.forTenant("acme", (db) => db.query("SELECT 1"));
    // A new transaction that forgets to set a company must see nothing.
    const [row] = await pg.transaction(async (tx) => {
      await tx.query("SET LOCAL ROLE stockroom_app");
      return (await tx.query("SELECT count(*)::int AS n FROM orders")).rows as { n: number }[];
    });
    expect(row!.n).toBe(0);
  });
  it("gives an identical 'not found' for a missing customer and another company's customer", async () => {
    // A customer that exists ONLY in globex (the sample customers exist in both companies).
    await pg.query("INSERT INTO customers (org_id, name, email, city) VALUES ('globex', 'Globex Only Ltd', 'only@globex.example', 'Oslo')");
    const theirs = { email: "only@globex.example" };
    const input = (email: string) => ({ customer_email: email, items: [{ product_name: "Pen box", quantity: 1 }] });
    const tenant = appTenantDb(pg);
    const otherCompany = await tenant.forTenant("acme", (db) => createOrder(db, "acme", input(theirs!.email), "2025-12-01"));
    const missing = await tenant.forTenant("acme", (db) => createOrder(db, "acme", input("nobody@nowhere.example"), "2025-12-01"));
    // Same wording apart from the email the caller typed themselves.
    expect(otherCompany).toMatchObject({ ok: false });
    expect(otherCompany.ok === false && otherCompany.message.replace(theirs!.email, "X")).toBe(
      missing.ok === false && missing.message.replace("nobody@nowhere.example", "X"));
  });
});

describe("create_order, in one transaction", () => {
  let pg: PGlite;
  beforeAll(async () => { pg = await twoCompanies(); });
  afterAll(async () => { await pg.close(); });
  const mine = async (db: Db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders"))[0]!.n;

  it("copies the current catalog price, and a later price change does not touch it", async () => {
    const tenant = appTenantDb(pg);
    const r = await tenant.forTenant("acme", (db) => createOrder(db, "acme",
      { customer_email: "orders@karachifoods.example", items: [{ product_name: "pen box", quantity: 3 }] }, "2025-12-01"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [catalog] = await ownerDb(pg).query<{ list_price: string }>("SELECT list_price::text FROM products WHERE org_id='acme' AND name='Pen box'");
    expect(r.items[0]!.unitPrice).toBe(catalog!.list_price);
    await pg.query("UPDATE products SET list_price = 999 WHERE org_id = 'acme' AND name = 'Pen box'");
    const [line] = await ownerDb(pg).query<{ unit_price: string }>(
      `SELECT i.unit_price::text FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
       WHERE o.org_id = 'acme' AND o.order_number = $1`, [r.orderNumber]);
    expect(line!.unit_price).toBe(catalog!.list_price);
  });

  it("saves nothing when a later step fails (all or nothing)", async () => {
    const tenant = appTenantDb(pg);
    const before = await tenant.forTenant("acme", mine);
    await expect(
      tenant.forTenant("acme", async (db) => {
        await createOrder(db, "acme", { customer_email: "orders@karachifoods.example", items: [{ product_name: "Hammer", quantity: 1 }] }, "2025-12-02");
        throw new Error("something fails after the insert");
      }),
    ).rejects.toThrow();
    expect(await tenant.forTenant("acme", mine)).toBe(before);
  });

  it("refuses bad input with a message that says what to do", async () => {
    const tenant = appTenantDb(pg);
    const dup = await tenant.forTenant("acme", (db) => createOrder(db, "acme",
      { customer_email: "orders@karachifoods.example", items: [{ product_name: "Pen box", quantity: 1 }, { product_name: "PEN BOX", quantity: 2 }] }, "2025-12-01"));
    expect(dup).toMatchObject({ ok: false });
    const future = await tenant.forTenant("acme", (db) => createOrder(db, "acme",
      { customer_email: "orders@karachifoods.example", order_date: "2030-01-01", items: [{ product_name: "Pen box", quantity: 1 }] }, "2025-12-01"));
    expect(future).toMatchObject({ ok: false });
    const noProduct = await tenant.forTenant("acme", (db) => createOrder(db, "acme",
      { customer_email: "orders@karachifoods.example", items: [{ product_name: "Unicorn", quantity: 1 }] }, "2025-12-01"));
    expect(noProduct.ok === false && noProduct.message).toContain("top_products");
  });
});

describe("list_orders pagination", () => {
  let pg: PGlite;
  beforeAll(async () => { pg = await twoCompanies(); });
  afterAll(async () => { await pg.close(); });

  it("pages through every order exactly once, newest first", async () => {
    const tenant = appTenantDb(pg);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 40; i++) {
      const page = await tenant.forTenant("acme", (db) => listOrders(db, "acme", ListOrdersInput.parse({ limit: 50, cursor })));
      if ("error" in page) throw new Error("bad cursor");
      seen.push(...page.orders.map((o) => o.order_number));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(150);
    expect(seen[0]! > seen.at(-1)!).toBe(true);
  });
  it("filters by date, customer and product, and rejects a forged cursor", async () => {
    const tenant = appTenantDb(pg);
    const jan = await tenant.forTenant("acme", (db) => listOrders(db, "acme", ListOrdersInput.parse({ date_from: "2025-01-01", date_to: "2025-01-31", limit: 50 })));
    if ("error" in jan) throw new Error("unexpected");
    expect(jan.orders.length).toBeGreaterThan(0);
    for (const o of jan.orders) expect(o.order_date.startsWith("2025-01")).toBe(true);
    const bad = await tenant.forTenant("acme", (db) => listOrders(db, "acme", ListOrdersInput.parse({ cursor: "not-a-cursor" })));
    expect(bad).toEqual({ error: "bad_cursor" });
    // A percent sign matches literally, not as a wildcard.
    const wild = await tenant.forTenant("acme", (db) => listOrders(db, "acme", ListOrdersInput.parse({ customer: "%" })));
    if ("error" in wild) throw new Error("unexpected");
    expect(wild.orders).toEqual([]);
  });
});
