import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import schema from "../migrations/0001_auth.sql?raw";
import { createServer, type ServerDeps } from "../src/tools";
import { d1CompanyAdmin } from "../src/company";
import { resolveTenant, type TenantContext } from "../src/tenant";
import type { TenantDb } from "../src/db";

// Create the auth tables once per test file, then add people and companies.
export async function setupDb(): Promise<void> {
  const statements = schema.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
  for (const sql of statements) await env.AUTH_DB.prepare(sql).run();
}

export async function addUser(id: string, name: string): Promise<void> {
  await env.AUTH_DB.prepare(
    "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
  ).bind(id, name, `${id}@example.com`, new Date().toISOString()).run();
}

export async function addOrg(id: string): Promise<void> {
  await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?1, ?1, ?2)")
    .bind(id, new Date().toISOString()).run();
}

export async function addMember(orgId: string, userId: string, role: string): Promise<void> {
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
  ).bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString()).run();
}

// Call tools as a given identity, through the real MCP handler (no token step).
// `db` is a stub that records which company each call used.
export const ctxOf = (userId: string, orgId: string, role: TenantContext["role"], tier: TenantContext["tier"] = "shared"): TenantContext =>
  ({ userId, orgId, role, tier, dbBinding: tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : null, requestId: "test" });

// Look up membership in the real (test) D1 and use a fixed shared registry.
export const resolveFor = (claims: Record<string, unknown>, tier: "shared" | "enterprise" = "shared") =>
  resolveTenant(claims, {
    membership: (orgId, userId) => env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).first<{ role: string }>(),
    registry: async () => ({ tier, dbBinding: tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : null }),
  });

export const kvStub = (): KVNamespace => env.SETTINGS;

export function callerFor(who: TenantContext, db: TenantDb, extra: Partial<ServerDeps> = {}) {
  const handler = createMcpHandler(() => createServer({ data: db, kv: env.SETTINGS, company: d1CompanyAdmin(env.AUTH_DB), ...extra }, who));
  let n = 0;
  return async (method: string, params: unknown) => {
    const res = await handler.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
      }),
    );
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data:")) ?? text;
    return JSON.parse(line.replace(/^data:\s*/, ""));
  };
}
