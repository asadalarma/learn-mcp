import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import schema from "../migrations/0001_auth.sql?raw";
import { createServer } from "../src/tools";
import type { Db } from "../src/db";
import type { Identity } from "../src/identity";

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
// `db` is a stub that records every query, so tests can see what company each one used.
export function callerFor(who: Identity, db: Db) {
  const handler = createMcpHandler(() => createServer(db, who));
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
