import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
let n = 0;

// Responses come as one SSE "data:" line of JSON-RPC.
async function rpc(method: string, params: unknown) {
  const res = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:")) ?? text;
  return JSON.parse(line.replace(/^data:\s*/, ""));
}
const call = (name: string, args: unknown) => rpc("tools/call", { name, arguments: args });

describe("notes tools", () => {
  it("lists four tools with the right annotations", async () => {
    const { result } = await rpc("tools/list", {});
    const byName = Object.fromEntries(result.tools.map((t: any) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    expect(byName.list_notes.annotations.readOnlyHint).toBe(true);
    expect(byName.delete_note.annotations.destructiveHint).toBe(true);
  });

  it("creates, reads, lists and deletes a note (state lives in KV)", async () => {
    const created = await call("create_note", { title: "Karachi Foods", body: "Wants a price list Friday", tag: "pricing" });
    const id = created.result.structuredContent.note.id;

    const got = await call("get_note", { id });
    expect(got.result.structuredContent.note.body).toContain("price list");

    const listed = await call("list_notes", {});
    expect(listed.result.structuredContent.notes.map((x: any) => x.id)).toContain(id);

    const del = await call("delete_note", { id });
    expect(del.result.structuredContent.deleted).toBe(true);
    const again = await call("get_note", { id });
    expect(again.result.isError).toBe(true);
  });

  it("returns a recoverable error that says what to do next", async () => {
    const res = await call("get_note", { id: "abcdef123456" });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("list_notes");
  });

  it("rejects bad input early", async () => {
    const res = await call("create_note", { title: "", body: "x", tag: "nonsense" });
    expect(res.error ?? res.result.isError).toBeTruthy();
  });

  it("publishes each note as a note://{id} resource", async () => {
    const created = await call("create_note", { title: "Resource test", body: "Seen as a resource", tag: "other" });
    const id = created.result.structuredContent.note.id;

    const list = await rpc("resources/list", {});
    expect(list.result.resources.map((r: any) => r.uri)).toContain(`note://${id}`);

    const read = await rpc("resources/read", { uri: `note://${id}` });
    expect(read.result.contents[0].text).toContain("Seen as a resource");

    await call("delete_note", { id });
  });

  it("refuses to read a missing or malformed resource", async () => {
    const missing = await rpc("resources/read", { uri: "note://abcdef123456" });
    expect(missing.error).toBeTruthy();
    const bad = await rpc("resources/read", { uri: "note://../etc" });
    expect(bad.error).toBeTruthy();
  });

  it("offers the summarize_notes prompt and fills in the tag", async () => {
    const list = await rpc("prompts/list", {});
    expect(list.result.prompts.map((p: any) => p.name)).toContain("summarize_notes");
    const got = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "pricing" } });
    expect(got.result.messages[0].content.text).toContain('tagged "pricing"');
    expect(got.result.messages[0].content.text).toContain("list_notes");
  });
});
