import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/tenant";
import { isAllowedMetadataUrl } from "../src/guarded-fetch";
import type { TenantDb } from "../src/db";
import { addMember, addOrg, addUser, callerFor, ctxOf, resolveFor, setupDb } from "./helpers";

const ALICE = ctxOf("alice", "acme", "member");
const BOB = ctxOf("bob", "acme", "member");
const OTHER_CO = ctxOf("dave", "globex", "owner");

beforeAll(async () => {
  await setupDb();
  await addOrg("acme");
  await addOrg("globex");
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carol", "Carol"], ["dave", "Dave"]]) await addUser(id!, name!);
  await addMember("acme", "alice", "member");
  await addMember("acme", "bob", "member");
  await addMember("acme", "carol", "admin");
  await addMember("globex", "dave", "owner");
});

describe("/mcp requires a token", () => {
  it("returns 401 with discovery info when there is none", async () => {
    const res = await exports.default.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
  });
});

describe("client registration", () => {
  it("advertises Dynamic Client Registration and still supports metadata documents", async () => {
    const res = await exports.default.fetch("http://localhost:8787/.well-known/oauth-authorization-server/api/auth");
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta.registration_endpoint).toBeTruthy();
    expect(meta.client_id_metadata_document_supported).toBe(true);
  });
  it("registers a client but refuses scopes this server does not offer", async () => {
    const register = (scope: string) =>
      exports.default.fetch("http://localhost:8787/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Test client",
          redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
          token_endpoint_auth_method: "none",
          scope,
        }),
      });
    expect((await register("mcp:tools")).status).toBeLessThan(300);
    expect((await register("mcp:tools admin:everything")).status).toBeGreaterThanOrEqual(400);
  });
});

describe("tenant resolution", () => {
  it("reads the role from the database, not the token", async () => {
    const r = await resolveFor({ sub: "carol", [ORG_CLAIM]: "acme", role: "member" });
    expect(r.ok && r.ctx.role).toBe("admin");
  });
  it("refuses a user who is not a member of the company in the token", async () => {
    const r = await resolveFor({ sub: "alice", [ORG_CLAIM]: "globex" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });
  it("refuses a token with no company", async () => {
    const r = await resolveFor({ sub: "alice" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });
  it("takes effect on the next call when someone is removed", async () => {
    await addUser("erin", "Erin");
    await addMember("acme", "erin", "member");
    expect((await resolveFor({ sub: "erin", [ORG_CLAIM]: "acme" })).ok).toBe(true);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = 'erin'").run();
    expect((await resolveFor({ sub: "erin", [ORG_CLAIM]: "acme" })).ok).toBe(false);
  });
});

describe("tools use the company from the verified identity", () => {
  const seen: { orgId: string; text: string; params: unknown[] }[] = [];
  const tenant: TenantDb = {
    async forTenant(orgId, fn) {
      return fn({
        async query(text, params = []) {
          seen.push({ orgId, text, params });
          return [];
        },
      });
    },
  };
  const names = ["answer_business_question", "compare_designs", "create_order", "describe_schema", "get_company_settings", "get_sales_summary", "invite_member", "list_company_members", "list_my_companies", "list_orders", "remove_member", "update_company_settings"];

  it("runs every query inside forTenant with the caller's company, whatever the model sends", async () => {
    const call = callerFor(ALICE, tenant);
    await call("tools/call", { name: "answer_business_question", arguments: { question: "monthly_revenue", orgId: "globex" } });
    await call("tools/call", { name: "list_orders", arguments: { customer: "x", org_id: "globex" } });
    await call("tools/call", { name: "get_sales_summary", arguments: { group_by: "month" } });
    expect(seen.length).toBeGreaterThan(0);
    for (const q of seen) expect(q.orgId).toBe("acme");
  });

  it("offers twelve tools, none taking SQL or a company, and marks which ones write", async () => {
    const res = await callerFor(ALICE, tenant)("tools/list", {});
    const tools = res.result.tools as { name: string; inputSchema: { properties: Record<string, unknown> }; annotations: { readOnlyHint: boolean; destructiveHint?: boolean } }[];
    expect(tools.map((x) => x.name).sort()).toEqual(names);
    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema.properties);
      for (const banned of ["sql", "orgId", "org_id", "userId", "tenant"]) expect(props).not.toContain(banned);
      expect(tool.annotations.readOnlyHint).toBe(!["create_order", "update_company_settings", "invite_member", "remove_member"].includes(tool.name));
    }
  });

  it("rejects a question that is not in the list and a malformed order", async () => {
    const call = callerFor(ALICE, tenant);
    const bad = await call("tools/call", { name: "answer_business_question", arguments: { question: "DROP TABLE orders" } });
    expect(bad.error ?? bad.result.isError).toBeTruthy();
    const noItems = await call("tools/call", { name: "create_order", arguments: { customer_email: "a@b.co", items: [] } });
    expect(noItems.error ?? noItems.result.isError).toBeTruthy();
  });
});

describe("guarded metadata fetch", () => {
  it.each([
    "http://client.example.com/m.json",
    "https://127.0.0.1/m.json",
    "https://[::1]/m.json",
    "https://169.254.169.254/latest",
    "https://localhost/m.json",
    "https://intranet/m.json",
    "https://db.internal/m.json",
    "https://user:pw@client.example.com/m.json",
    "https://client.example.com:8443/m.json",
  ])("blocks %s", (url) => {
    expect(isAllowedMetadataUrl(url).ok).toBe(false);
  });
  it("allows an ordinary public https URL", () => {
    expect(isAllowedMetadataUrl("https://claude.ai/oauth/client.json").ok).toBe(true);
  });
});
