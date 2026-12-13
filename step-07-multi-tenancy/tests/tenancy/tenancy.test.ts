import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createRouter } from "../../src/router";
import { resolveTenant, tenantKey, tenantObjectName, parseEnvelope, envelopeOf, ORG_CLAIM, type TenantContext } from "../../src/tenant";
import { getSettings, updateSettings } from "../../src/settings";
import { appTenantDb, appNoTenantDb, freshDb, ownerDb, seed } from "../../test/db/support";

// Two companies in two different kinds of database:
//   acme   (shared tier)     lives in the shared database, next to a second shared company, "hooli"
//   globex (enterprise tier) lives alone in its own dedicated database
// The same migrations built both. Every attack below must fail.

let shared: PGlite;
let dedicated: PGlite;
const router = () => createRouter({ shared: appTenantDb(shared), dedicated: { HYPERDRIVE_ENTERPRISE: appTenantDb(dedicated) } });

const ctx = (userId: string, orgId: string, role: TenantContext["role"] = "member"): TenantContext => ({
  userId, orgId, role, tier: orgId === "globex" ? "enterprise" : "shared",
  dbBinding: orgId === "globex" ? "HYPERDRIVE_ENTERPRISE" : null, requestId: "t",
});

// A tiny in-memory KV, enough for get/put/delete.
function memoryKv() {
  const m = new Map<string, string>();
  const kv = {
    get: async (k: string) => (m.has(k) ? JSON.parse(m.get(k)!) : null),
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
  return { kv: kv as unknown as KVNamespace, keys: () => [...m.keys()] };
}

beforeAll(async () => {
  shared = await freshDb();
  dedicated = await freshDb();
  await seed(shared, "acme");
  await seed(shared, "hooli");
  await seed(dedicated, "globex");
  await shared.query("INSERT INTO tenants (org_id, tier) VALUES ('acme','shared'), ('hooli','shared')");
  await shared.query("INSERT INTO tenants (org_id, tier, db_binding) VALUES ('globex','enterprise','HYPERDRIVE_ENTERPRISE')");
});

describe("tenant helpers", () => {
  const a = ctx("alice", "acme");
  it("builds keys and object names that start with the company", () => {
    expect(tenantKey(a, "settings")).toBe("org:acme:settings");
    expect(tenantKey(a, "note", "7")).toBe("org:acme:note:7");
    expect(tenantObjectName(a)).toBe("org:acme:user:alice");
  });
  it("refuses parts that could forge another company's key", () => {
    for (const bad of ["x:org:globex", "a b", "", "line\nbreak"]) expect(() => tenantKey(a, bad)).toThrow();
  });
  it("carries and validates the tenant envelope", () => {
    expect(envelopeOf(a)).toEqual({ orgId: "acme", userId: "alice", requestId: "t" });
    expect(() => parseEnvelope({ orgId: "acme" })).toThrow();
    expect(() => parseEnvelope(null)).toThrow();
  });
});

describe("resolving the tenant", () => {
  const members: Record<string, string> = { "acme|alice": "member", "acme|carol": "admin", "globex|dave": "owner" };
  const lookups = {
    membership: async (o: string, u: string) => (members[`${o}|${u}`] ? { role: members[`${o}|${u}`]! } : null),
    registry: async (o: string) => (o === "globex" ? { tier: "enterprise" as const, dbBinding: "HYPERDRIVE_ENTERPRISE" } : null),
  };
  it("takes the role from the database and the tier from the registry", async () => {
    const r = await resolveTenant({ sub: "dave", [ORG_CLAIM]: "globex", role: "member" }, lookups);
    expect(r).toMatchObject({ ok: true, ctx: { role: "owner", tier: "enterprise", dbBinding: "HYPERDRIVE_ENTERPRISE" } });
  });
  it("ATTACK: switching to a company the user does not belong to", async () => {
    expect(await resolveTenant({ sub: "alice", [ORG_CLAIM]: "globex" }, lookups)).toMatchObject({ ok: false, status: 403 });
  });
  it("ATTACK: access after removal and after demotion takes effect on the next call", async () => {
    expect((await resolveTenant({ sub: "carol", [ORG_CLAIM]: "acme" }, lookups) as { ctx: TenantContext }).ctx.role).toBe("admin");
    members["acme|carol"] = "member"; // demoted
    expect((await resolveTenant({ sub: "carol", [ORG_CLAIM]: "acme" }, lookups) as { ctx: TenantContext }).ctx.role).toBe("member");
    delete members["acme|carol"]; // removed
    expect(await resolveTenant({ sub: "carol", [ORG_CLAIM]: "acme" }, lookups)).toMatchObject({ ok: false, status: 403 });
  });
});

describe("the router", () => {
  it("sends each company to its own database", async () => {
    const r = router();
    const count = (c: TenantContext) => r.dataFor(c).forTenant(c.orgId, (db) => db.query<{ n: string }>("SELECT count(*)::text AS n FROM orders"));
    expect((await count(ctx("u", "acme")))[0]!.n).not.toBe("0");
    expect((await count(ctx("u", "globex")))[0]!.n).not.toBe("0");
  });
  it("fails closed: an enterprise company never falls back to the shared database", () => {
    const r = createRouter({ shared: appTenantDb(shared), dedicated: {} });
    expect(() => r.dataFor(ctx("u", "globex"))).toThrow(/not available/);
    expect(() => r.dataFor({ orgId: "globex", tier: "enterprise", dbBinding: "SOMETHING_ELSE" })).toThrow();
  });
  it("reads the registry through the same tenant-scoped door", async () => {
    const rows = await router().shared.forTenant("globex", (db) => db.query("SELECT tier FROM tenants WHERE org_id = 'globex'"));
    expect(rows).toHaveLength(1);
    const other = await router().shared.forTenant("acme", (db) => db.query("SELECT tier FROM tenants WHERE org_id = 'globex'"));
    expect(other).toHaveLength(0); // acme cannot even see that globex is an enterprise company
  });
});

describe("cross-tenant attacks", () => {
  const acme = () => router().dataFor(ctx("alice", "acme"));
  const globex = () => router().dataFor(ctx("dave", "globex", "owner"));
  const ids = async (pg: PGlite, org: string) => (await ownerDb(pg).query<{ order_id: number }>("SELECT order_id FROM orders WHERE org_id = $1 ORDER BY 1", [org])).map((r) => r.order_id);

  it("ATTACK: guessed order IDs of another company return nothing, in the shared and the dedicated database", async () => {
    const hooliIds = await ids(shared, "hooli");
    const globexIds = await ids(dedicated, "globex");
    expect(hooliIds.length).toBeGreaterThan(0);
    const fromAcme = await acme().forTenant("acme", (db) => db.query("SELECT 1 FROM orders WHERE org_id = 'hooli'"));
    expect(fromAcme).toHaveLength(0);
    // the dedicated company's data is not even in the shared database
    const guessed = await acme().forTenant("acme", (db) => db.query("SELECT 1 FROM orders WHERE order_id = ANY($1::int[]) AND org_id = 'globex'", [globexIds]));
    expect(guessed).toHaveLength(0);
    expect((await ownerDb(shared).query("SELECT 1 FROM orders WHERE org_id = 'globex'"))).toHaveLength(0);
    // and the dedicated database holds none of the shared companies' rows
    expect((await ownerDb(dedicated).query("SELECT 1 FROM orders WHERE org_id IN ('acme','hooli')"))).toHaveLength(0);
  });

  it("ATTACK: a query with its WHERE clause removed still returns only my own company (RLS)", async () => {
    for (const [data, org] of [[acme(), "acme"], [globex(), "globex"]] as const) {
      const rows = await data.forTenant(org, (db) => db.query<{ org_id: string }>("SELECT org_id FROM orders"));
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.org_id))).toEqual(new Set([org]));
    }
    const hooli = await router().shared.forTenant("hooli", (db) => db.query<{ org_id: string }>("SELECT org_id FROM customers"));
    expect(new Set(hooli.map((r) => r.org_id))).toEqual(new Set(["hooli"]));
  });

  it("ATTACK: forgetting to set the company sees nothing (fails closed)", async () => {
    const rows = await appNoTenantDb(shared).forTenant("acme", (db) => db.query("SELECT 1 FROM orders"));
    expect(rows).toHaveLength(0);
  });

  it("ATTACK: writing a row for another company is refused", async () => {
    await expect(
      acme().forTenant("acme", (db) => db.query("INSERT INTO company_settings (org_id, currency) VALUES ('hooli','EUR')")),
    ).rejects.toThrow();
    await acme().forTenant("acme", (db) => db.query("UPDATE company_settings SET currency = 'XXX' WHERE org_id = 'hooli'"));
    const [h] = await ownerDb(shared).query<{ currency: string }>("SELECT currency FROM company_settings WHERE org_id = 'hooli'");
    expect(h?.currency ?? "USD").not.toBe("XXX");
  });

  it("ATTACK: guessed KV keys and a forged key part", async () => {
    const { kv, keys } = memoryKv();
    await updateSettings(acme(), kv, ctx("alice", "acme", "admin"), { currency: "EUR" });
    await getSettings(acme(), kv, ctx("alice", "acme", "admin")); // refills acme's own key
    await getSettings(globex(), kv, ctx("dave", "globex", "owner"));
    expect(keys().sort()).toEqual(["org:acme:settings", "org:globex:settings"]);
    expect(() => tenantKey(ctx("alice", "acme"), "x:org:globex:settings")).toThrow();
    // company B reads its OWN key, so it never sees company A's cached currency
    const b = await getSettings(globex(), kv, ctx("dave", "globex", "owner"));
    expect(b.settings.currency).toBe("USD");
  });

  it("settings are per company and the cache is cleared on update", async () => {
    const { kv, keys } = memoryKv();
    const a = ctx("alice", "acme", "admin");
    expect((await getSettings(acme(), kv, a)).cached).toBe(false);
    expect((await getSettings(acme(), kv, a)).cached).toBe(true);
    await updateSettings(acme(), kv, a, { currency: "GBP", sales_threshold: 5000 });
    expect(keys()).not.toContain("org:acme:settings");
    expect((await getSettings(acme(), kv, a)).settings).toMatchObject({ currency: "GBP", sales_threshold: 5000 });
    // the dedicated company is untouched, and lives in its own database
    expect((await getSettings(globex(), kv, ctx("dave", "globex", "owner"))).settings.currency).toBe("USD");
    expect(await ownerDb(dedicated).query("SELECT 1 FROM company_settings WHERE org_id = 'acme'")).toHaveLength(0);
  });

  it("the tenant registry cannot be changed by the connector role", async () => {
    await expect(acme().forTenant("acme", (db) => db.query("UPDATE tenants SET tier = 'shared'"))).rejects.toThrow();
    await expect(acme().forTenant("acme", (db) => db.query("DELETE FROM tenants"))).rejects.toThrow();
  });
});
