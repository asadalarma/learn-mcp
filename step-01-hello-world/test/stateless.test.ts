import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

async function callGreet(name: string): Promise<string> {
  const res = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
  return res.text();
}

describe("stateless /mcp", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);
    const bodies = await Promise.all(names.map(callGreet));
    bodies.forEach((body, i) => {
      expect(body).toContain(`Hello, ${names[i]}!`);
      // No other caller's name appears in this response.
      names.filter((n) => n !== names[i] && !names[i]!.startsWith(n) && !n.startsWith(names[i]!))
        .forEach((other) => expect(body).not.toContain(`Hello, ${other}!`));
    });
  });
});
