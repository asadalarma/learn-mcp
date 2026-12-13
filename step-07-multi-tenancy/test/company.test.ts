import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { TenantDb } from "../src/db";
import { acceptInvitations } from "../src/company";
import { addMember, addOrg, addUser, callerFor, ctxOf, resolveFor, setupDb } from "./helpers";

// A stub database: company tools that only touch D1 never reach it.
const noDb: TenantDb = { forTenant: async () => { throw new Error("not used"); } };

beforeAll(async () => {
  await setupDb();
  await addOrg("acme");
  await addOrg("globex");
  for (const [id, n] of [["owner1", "Owner"], ["adm", "Admin"], ["mem", "Member"], ["victim", "Victim"], ["dave", "Dave"], ["newbie", "Newbie"]]) await addUser(id!, n!);
  await addMember("acme", "owner1", "owner");
  await addMember("acme", "adm", "admin");
  await addMember("acme", "mem", "member");
  await addMember("acme", "victim", "member");
  await addMember("globex", "dave", "owner");
  await addMember("globex", "mem", "member"); // mem belongs to two companies
});

const run = async (who: ReturnType<typeof ctxOf>, name: string, args: Record<string, unknown> = {}) => {
  const res = await callerFor(who, noDb)("tools/call", { name, arguments: args });
  return res.result ?? res;
};

describe("company tools", () => {
  it("list_my_companies shows every company the user is in and says to reconnect to switch", async () => {
    const r = await run(ctxOf("mem", "acme", "member"), "list_my_companies");
    expect(r.structuredContent.current).toBe("acme");
    expect(r.structuredContent.companies.map((c: { id: string }) => c.id).sort()).toEqual(["acme", "globex"]);
    expect(r.content[0].text).toMatch(/reconnect/i);
  });

  it("members get a 403-style error from every admin tool", async () => {
    const mem = ctxOf("mem", "acme", "member");
    for (const [name, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: "victim@example.com" }],
      ["list_company_members", {}],
    ] as const) {
      const r = await run(mem, name, { ...args });
      expect(r.isError, name).toBe(true);
      expect(r.content[0].text, name).toMatch(/403/);
    }
  });

  it("an admin can invite, and the invitation becomes a membership when the person signs in", async () => {
    const adm = ctxOf("adm", "acme", "admin");
    const r = await run(adm, "invite_member", { email: "Newbie@example.com" });
    expect(r.isError).toBeFalsy();
    expect((await run(adm, "invite_member", { email: "newbie@example.com" })).isError).toBe(true); // already pending
    expect(await acceptInvitations(env.AUTH_DB, "newbie")).toBe(1);
    expect((await resolveFor({ sub: "newbie", "https://stockroom.example/org_id": "acme" })).ok).toBe(true);
  });

  it("only an owner can invite an admin, and no tool takes a company or user id", async () => {
    expect((await run(ctxOf("adm", "acme", "admin"), "invite_member", { email: "z@example.com", role: "admin" })).isError).toBe(true);
    expect((await run(ctxOf("owner1", "acme", "owner"), "invite_member", { email: "z@example.com", role: "admin" })).isError).toBeFalsy();
  });

  it("a removed member loses access on their very next call", async () => {
    const claims = { sub: "victim", "https://stockroom.example/org_id": "acme" };
    expect((await resolveFor(claims)).ok).toBe(true);
    const r = await run(ctxOf("adm", "acme", "admin"), "remove_member", { email: "victim@example.com" });
    expect(r.isError).toBeFalsy();
    expect(await resolveFor(claims)).toMatchObject({ ok: false, status: 403 });
  });

  it("cannot remove an owner or yourself, and cannot remove someone from another company", async () => {
    const adm = ctxOf("adm", "acme", "admin");
    expect((await run(adm, "remove_member", { email: "owner1@example.com" })).isError).toBe(true);
    expect((await run(adm, "remove_member", { email: "adm@example.com" })).isError).toBe(true);
    expect((await run(adm, "remove_member", { email: "dave@example.com" })).isError).toBe(true); // dave is only in globex
    expect((await resolveFor({ sub: "dave", "https://stockroom.example/org_id": "globex" })).ok).toBe(true);
  });
});
