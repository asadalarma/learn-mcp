import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM, resolveIdentity } from "../src/identity";
import { isAllowedMetadataUrl } from "../src/guarded-fetch";
import { addMember, addOrg, addUser, callerFor, setupDb } from "./helpers";

const ALICE = { userId: "alice", orgId: "acme", role: "member" as const };
const BOB = { userId: "bob", orgId: "acme", role: "member" as const };
const ADMIN = { userId: "carol", orgId: "acme", role: "admin" as const };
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

describe("notes are per user and per company", () => {
  it("one user cannot read, list or delete another user's note", async () => {
    const alice = callerFor(ALICE);
    const bob = callerFor(BOB);
    const made = await alice("tools/call", { name: "create_note", arguments: { title: "Secret", body: "alice only", tag: "other" } });
    const id = made.result.structuredContent.note.id;

    const read = await bob("tools/call", { name: "get_note", arguments: { id } });
    expect(read.result.isError).toBe(true);
    const list = await bob("tools/call", { name: "list_notes", arguments: {} });
    expect(list.result.structuredContent.notes).toEqual([]);
    const del = await bob("tools/call", { name: "delete_note", arguments: { id } });
    expect(del.result.isError).toBe(true);
    const res = await bob("resources/read", { uri: `note://${id}` });
    expect(res.error).toBeTruthy();

    const still = await alice("tools/call", { name: "get_note", arguments: { id } });
    expect(still.result.structuredContent.note.body).toBe("alice only");
  });

  it("a user in another company cannot see it either", async () => {
    const dave = callerFor(OTHER_CO);
    const list = await dave("tools/call", { name: "list_notes", arguments: {} });
    expect(list.result.structuredContent.notes).toEqual([]);
  });
});

describe("admin-only tool", () => {
  it("a member gets a clear 403-style error", async () => {
    const res = await callerFor(ALICE)("tools/call", { name: "list_company_members", arguments: {} });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("403");
  });
  it("an admin sees only their own company's people", async () => {
    const res = await callerFor(ADMIN)("tools/call", { name: "list_company_members", arguments: {} });
    const emails = res.result.structuredContent.members.map((m: { email: string }) => m.email).sort();
    expect(emails).toEqual(["alice@example.com", "bob@example.com", "carol@example.com"]);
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
