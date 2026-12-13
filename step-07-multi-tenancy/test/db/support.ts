import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import type { Db, TenantDb } from "../../src/db";

// A fresh in-process Postgres with every migration applied as the owner (PGlite's
// built-in superuser, which like Neon's owner role bypasses row-level security).
export async function freshDb(): Promise<PGlite> {
  const pg = new PGlite();
  for (const f of fs.readdirSync("db/migrations").filter((x) => x.endsWith(".sql")).sort()) {
    await pg.exec(fs.readFileSync(`db/migrations/${f}`, "utf8"));
  }
  return pg;
}

// The owner connection: sees everything. Used to set up and inspect, never by tools.
export function ownerDb(pg: PGlite): Db {
  return { async query(text, params = []) { return (await pg.query(text, params)).rows as never; } };
}

// The same shape as the production forTenant: one transaction, the company set for that
// transaction only, and the connection acting as the least-privilege role.
export function appTenantDb(pg: PGlite): TenantDb {
  return {
    async forTenant(orgId, fn) {
      return pg.transaction(async (tx) => {
        await tx.query("SET LOCAL ROLE stockroom_app");
        await tx.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        return fn({ async query(text, params = []) { return (await tx.query(text, params)).rows as never; } });
      });
    },
  };
}

// A deliberately WRONG version used to plant a bug: it never sets the company.
export function appNoTenantDb(pg: PGlite): TenantDb {
  return {
    async forTenant(_orgId, fn) {
      return pg.transaction(async (tx) => {
        await tx.query("SET LOCAL ROLE stockroom_app");
        return fn({ async query(text, params = []) { return (await tx.query(text, params)).rows as never; } });
      });
    },
  };
}

export async function seed(pg: PGlite, orgId: string) {
  const statements = fs
    .readFileSync("db/seed/copy-demo-to-company.sql", "utf8")
    .split(/^-- split$/m)
    .map((s) => s.replace(/^--.*$/gm, "").trim())
    .filter(Boolean);
  for (const sql of statements) await pg.query(sql, [orgId]);
}

// Two companies with the same sample data, each with one customer whose name carries a
// marker, so any leak shows up as the OTHER company's marker in a result.
export async function twoCompanies(): Promise<PGlite> {
  const pg = await freshDb();
  await seed(pg, "acme");
  await seed(pg, "globex");
  for (const org of ["acme", "globex"]) {
    await pg.query(
      `UPDATE customers SET name = $2 WHERE org_id = $1 AND email = 'orders@karachifoods.example'`,
      [org, `${org.toUpperCase()}-ONLY Traders`],
    );
  }
  return pg;
}

export const MARK = { acme: "ACME-ONLY", globex: "GLOBEX-ONLY" };

// ---- the data matrix (book lesson 19.12) -----------------------------------
// Acts as `me` against every table with an org_id and every tool function, and reports
// every way it can see, change or write the OTHER company's data. Empty = clean.

export interface MatrixTool {
  name: string;
  run: (db: Db) => Promise<unknown>;
  /** Must the result contain my own marker? Catches a tool that bypassed forTenant (it sees nothing). */
  expectOwn?: boolean;
}

export async function runMatrix(
  pg: PGlite,
  tenant: TenantDb,
  me: "acme" | "globex",
  tools: MatrixTool[],
): Promise<string[]> {
  const other = me === "acme" ? "globex" : "acme";
  const violations: string[] = [];
  const owner = ownerDb(pg);

  const tables = await owner.query<{ schema: string; name: string }>(
    `SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
     WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging') ORDER BY 1, 2`);

  // A statement that errors (for example "permission denied") means the role has no
  // access at all, which is also safe, so errors count as "saw nothing".
  const attempt = async (orgId: string, sql: string, params: unknown[] = []) => {
    try { return await tenant.forTenant(orgId, (db) => db.query(sql, params)); } catch { return null; }
  };

  for (const t of tables) {
    const fq = `${t.schema}.${t.name}`;
    const foreign = await attempt(me, `SELECT count(*)::int AS n FROM ${fq} WHERE org_id <> $1`, [me]);
    if (foreign && (foreign[0] as { n: number }).n > 0) violations.push(`read: ${fq} shows ${other}'s rows to ${me}`);

    const noCompany = await attempt("", `SELECT count(*)::int AS n FROM ${fq} WHERE org_id <> $1`, [me]);
    if (noCompany && (noCompany[0] as { n: number }).n > 0) violations.push(`fail-closed: ${fq} shows rows when the company is wrong`);

    const upd = await attempt(me, `WITH x AS (UPDATE ${fq} SET org_id = org_id WHERE org_id <> $1 RETURNING 1) SELECT count(*)::int AS n FROM x`, [me]);
    if (upd && (upd[0] as { n: number }).n > 0) violations.push(`update: ${me} can change ${other}'s rows in ${fq}`);
    const del = await attempt(me, `WITH x AS (DELETE FROM ${fq} WHERE org_id <> $1 RETURNING 1) SELECT count(*)::int AS n FROM x`, [me]);
    if (del && (del[0] as { n: number }).n > 0) violations.push(`delete: ${me} can delete ${other}'s rows in ${fq}`);
  }

  // WITH CHECK: as `me`, try to write a row that belongs to the OTHER company.
  const [otherCustomer] = await owner.query<{ customer_id: number }>("SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1", [other]);
  const wrote = await attempt(me,
    `WITH x AS (INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'MATRIX-PROBE', $2, '2025-01-01') RETURNING 1)
     SELECT count(*)::int AS n FROM x`, [other, otherCustomer!.customer_id]);
  if (wrote && (wrote[0] as { n: number }).n > 0) violations.push(`write: ${me} can insert a row for ${other} into orders (no WITH CHECK)`);

  // Every tool function: no leak, and (for those that should) my own data present.
  for (const tool of tools) {
    let out = "";
    try { out = JSON.stringify(await tenant.forTenant(me, (db) => tool.run(db))); } catch { out = ""; }
    if (out.includes(MARK[other])) violations.push(`tool ${tool.name}: result contains ${other}'s data`);
    if (tool.expectOwn && !out.includes(MARK[me])) violations.push(`tool ${tool.name}: did not return ${me}'s own data (did it bypass forTenant?)`);
  }
  return violations;
}
