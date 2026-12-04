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
});
