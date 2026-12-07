import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM, resolveIdentity } from "../src/identity";
import { isAllowedMetadataUrl } from "../src/guarded-fetch";
import type { Db } from "../src/db";
import { addMember, addOrg, addUser, callerFor, setupDb } from "./helpers";

const ALICE = { userId: "alice", orgId: "acme", role: "member" as const };
const BOB = { userId: "bob", orgId: "acme", role: "member" as const };
const OTHER_CO = { userId: "dave", orgId: "globex", role: "owner" as const };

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

describe("identity", () => {
  it("reads the role from the database, not the token", async () => {
    const r = await resolveIdentity(env.AUTH_DB, { sub: "carol", [ORG_CLAIM]: "acme", role: "member" });
    expect(r.ok && r.identity.role).toBe("admin");
  });
  it("refuses a user who is not a member of the company in the token", async () => {
    const r = await resolveIdentity(env.AUTH_DB, { sub: "alice", [ORG_CLAIM]: "globex" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });
  it("refuses a token with no company", async () => {
    const r = await resolveIdentity(env.AUTH_DB, { sub: "alice" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });
  it("takes effect on the next call when someone is removed", async () => {
    await addUser("erin", "Erin");
    await addMember("acme", "erin", "member");
    expect((await resolveIdentity(env.AUTH_DB, { sub: "erin", [ORG_CLAIM]: "acme" })).ok).toBe(true);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = 'erin'").run();
    expect((await resolveIdentity(env.AUTH_DB, { sub: "erin", [ORG_CLAIM]: "acme" })).ok).toBe(false);
  });
});

describe("tools use the company from the verified identity", () => {
  const seen: { text: string; params: unknown[] }[] = [];
  const db: Db = {
    async query(text, params = []) {
      seen.push({ text, params });
      return [];
    },
  };

  it("passes the caller's company as $1 and takes no company from the model", async () => {
    const call = callerFor(ALICE, db);
    await call("tools/call", { name: "answer_business_question", arguments: { question: "monthly_revenue", orgId: "globex" } });
    const q = seen.at(-1)!;
    expect(q.params[0]).toBe("acme");
    expect(q.text).toContain("org_id = $1");
  });

  it("lists exactly the three read-only tools, none taking SQL or a company", async () => {
    const res = await callerFor(ALICE, db)("tools/list", {});
    const tools = res.result.tools as { name: string; inputSchema: { properties: Record<string, unknown> }; annotations: { readOnlyHint: boolean } }[];
    expect(tools.map((x) => x.name).sort()).toEqual(["answer_business_question", "compare_designs", "describe_schema"]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(Object.keys(tool.inputSchema.properties).sort()).not.toContain("sql");
      expect(Object.keys(tool.inputSchema.properties).sort()).not.toContain("orgId");
    }
  });

  it("rejects a question that is not in the list", async () => {
    const res = await callerFor(ALICE, db)("tools/call", { name: "answer_business_question", arguments: { question: "DROP TABLE orders" } });
    expect(res.error ?? res.result.isError).toBeTruthy();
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
