import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../../src/db";
import { QUESTION_NAMES, answerQuestion, compareDesigns, describeSchema } from "../../src/sales";

let pg: PGlite;
const db: Db = {
  async query(text, params = []) {
    return (await pg.query(text, params)).rows as never;
  },
};

// Same statements the seed script runs, with $1 = the target company.
async function seed(orgId: string) {
  const statements = fs
    .readFileSync("db/seed/copy-demo-to-company.sql", "utf8")
    .split(/^-- split$/m)
    .map((s) => s.replace(/^--.*$/gm, "").trim())
    .filter(Boolean);
  for (const sql of statements) await pg.query(sql, [orgId]);
}

beforeAll(async () => {
  pg = new PGlite();
  for (const f of fs.readdirSync("db/migrations").filter((x) => x.endsWith(".sql")).sort()) {
    await pg.exec(fs.readFileSync(`db/migrations/${f}`, "utf8"));
  }
  await seed("acme");
});

const one = async (sql: string, params: unknown[] = []) => (await pg.query(sql, params)).rows[0] as Record<string, unknown>;

describe("the migrations", () => {
  it("load the messy spreadsheet with its anomalies", async () => {
    expect(await one("SELECT count(*)::int n FROM staging.flat_sales WHERE org_id='demo' AND product_name LIKE '%;%'")).toEqual({ n: 5 });
    expect(await one(`SELECT count(*)::int n FROM (SELECT customer_email FROM staging.flat_sales WHERE org_id='demo'
      GROUP BY 1 HAVING count(DISTINCT customer_city) > 1) t`)).toEqual({ n: 1 });
  });
  it("lose nothing on the way to 3NF (same number of order lines, same revenue)", async () => {
    const flatLines = await one(`SELECT count(*)::int n FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(string_to_array(f.product_name, ';')) WHERE f.org_id='demo'`);
    const items = await one("SELECT count(*)::int n, sum(quantity*unit_price)::numeric(12,2)::text rev FROM order_items WHERE org_id='demo'");
    const firstNf = await one("SELECT sum(quantity*product_price)::numeric(12,2)::text rev FROM staging.sales_1nf WHERE org_id='demo'");
    expect(items.n).toBe(flatLines.n);
    expect(items.rev).toBe(firstNf.rev);
  });
  it("give each customer exactly one city", async () => {
    expect(await one("SELECT count(*)::int n FROM (SELECT email FROM customers WHERE org_id='demo' GROUP BY 1 HAVING count(*) > 1) t")).toEqual({ n: 0 });
  });
});

describe("constraints enforce the rules", () => {
  it("refuse an order item that points at another company's order", async () => {
    await expect(
      pg.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
                SELECT 'acme', o.order_id, p.product_id, 1, 1 FROM orders o, products p
                WHERE o.org_id = 'demo' AND p.org_id = 'acme' LIMIT 1`),
    ).rejects.toThrow(/foreign key|violates/i);
  });
  it("refuse a zero quantity, a negative price and a bad email", async () => {
    await expect(pg.query("UPDATE order_items SET quantity = 0 WHERE org_id = 'acme' AND ctid = (SELECT min(ctid) FROM order_items WHERE org_id = 'acme')")).rejects.toThrow();
    await expect(pg.query("UPDATE order_items SET unit_price = -1 WHERE org_id = 'acme' AND ctid = (SELECT min(ctid) FROM order_items WHERE org_id = 'acme')")).rejects.toThrow();
    await expect(pg.query("INSERT INTO customers (org_id, name, email, city) VALUES ('acme','X','not-an-email','Y')")).rejects.toThrow();
  });
  it("keep the sale price when the catalog price changes (a copy on purpose)", async () => {
    const before = await one("SELECT sum(quantity*unit_price)::numeric(12,2)::text t FROM order_items WHERE org_id='acme'");
    await pg.query("UPDATE products SET list_price = list_price * 2 WHERE org_id = 'acme'");
    expect(await one("SELECT sum(quantity*unit_price)::numeric(12,2)::text t FROM order_items WHERE org_id='acme'")).toEqual(before);
  });
});

describe("the seed script", () => {
  it("copies the demo data once and is safe to run twice", async () => {
    const before = await one("SELECT count(*)::int n FROM order_items WHERE org_id='acme'");
    await seed("acme");
    expect(await one("SELECT count(*)::int n FROM order_items WHERE org_id='acme'")).toEqual(before);
    expect(before.n).toBe((await one("SELECT count(*)::int n FROM order_items WHERE org_id='demo'")).n);
  });
});

describe("the ten fixed questions", () => {
  it.each(QUESTION_NAMES)("%s returns rows for the company that has data", async (name) => {
    const r = await answerQuestion(db, "acme", name, 5);
    expect(r.rows.length).toBeGreaterThan(0);
    if (["top_products", "best_customers", "slowest_products", "repeat_customers"].includes(name)) {
      expect(r.rows.length).toBeLessThanOrEqual(5);
    }
  });
  it.each(QUESTION_NAMES)("%s returns nothing for a company with no data", async (name) => {
    expect((await answerQuestion(db, "empty-co", name, 5)).rows).toEqual([]);
  });
  it("monthly revenue adds up to the order items total", async () => {
    const r = await answerQuestion(db, "acme", "monthly_revenue", 5);
    const sum = r.rows.reduce((s, x) => s + Number(x.revenue), 0);
    const total = Number((await one("SELECT sum(quantity*unit_price) t FROM order_items WHERE org_id='acme'")).t);
    expect(sum).toBeCloseTo(total, 2);
  });
});

describe("one company never sees another's rows", () => {
  it("a company with different data gets different answers", async () => {
    await pg.query("INSERT INTO categories (org_id, name) VALUES ('globex', 'Tools')");
    await pg.query("INSERT INTO customers (org_id, name, email, city) VALUES ('globex','Only Globex','a@globex.example','Oslo')");
    const r = await answerQuestion(db, "globex", "revenue_by_city", 5);
    expect(r.rows).toEqual([]); // customer has no orders, and acme's cities never appear
    const acme = await answerQuestion(db, "acme", "revenue_by_city", 5);
    expect(JSON.stringify(acme.rows)).not.toContain("Oslo");
  });
});

describe("compare_designs", () => {
  it("shows the flat design splitting a customer across two cities", async () => {
    const r = await compareDesigns(db, "acme", "revenue_by_city", 5);
    expect(r.anomalies.customersWithMoreThanOneCity).toBe(1);
    expect(r.anomalies.rowsWithSeveralProductsInOneCell).toBe(5);
    const flatCities = r.flat.rows.map((x) => x.city);
    const normCities = r.normalized.rows.map((x) => x.city);
    // Flat: the same customer shows up under BOTH cities. Normalized: one city, all revenue.
    expect(flatCities).toEqual(expect.arrayContaining(["Lahore", "Gujrat"]));
    expect(normCities).toContain("Gujrat");
    expect(normCities).not.toContain("Lahore");
    expect(Number(r.anomalies.totalRevenueFlat)).toBeLessThan(Number(r.anomalies.totalRevenueNormalized));
  });
});

describe("describe_schema", () => {
  it("lists the five tables with composite keys that include org_id", async () => {
    const s = await describeSchema(db);
    expect(s.tables.map((t) => t.name)).toEqual(["categories", "customers", "products", "orders", "order_items"]);
    for (const t of s.tables) {
      const pk = t.constraints.find((c) => c.type === "PRIMARY KEY");
      expect(pk?.definition).toContain("org_id");
    }
  });
});
