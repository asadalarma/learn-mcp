# Step 01 notes

**Live `/mcp` URL:** _not deployed yet. Run `npm run deploy`, then put `https://learn-mcp-step-01.asad-learn.workers.dev/mcp` here._

## How it works

- `src/index.ts` creates the handler once with `createMcpHandler`. The handler calls `createServer()` on every request, which builds a new `McpServer` and registers `greet` and `get_time`. No state is kept between requests.
- `wrangler.jsonc` names the Worker `learn-mcp-step-01`. It has no `nodejs_compat` flag.

## Run, test, deploy

```bash
cd step-01-hello-world
npm install
npm run dev          # http://localhost:8787/mcp
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npx @modelcontextprotocol/inspector   # connect to http://localhost:8787/mcp
npm run deploy       # after: npx wrangler login
```

## Connecting clients

- **claude.ai / Claude Desktop:** Settings, Connectors, add custom connector, paste the `/mcp` URL. Try: "Use the greet tool to greet Amina."
- **ChatGPT:** Plugins (developer mode), add a custom MCP server with the same URL. Try: "@learn-mcp-step-01 greet Amina."

## Test note

The test config pins `compatibilityDate` to 2026-08-22 because the local workerd binary can lag behind today's date. The Worker itself uses the date in `wrangler.jsonc`.

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own.

I have learn npx wrangler , and mcp server how to connect it using claude or chatgpt. how to deploy on cloudflare using wrangler login command. mcp connector is giving error 404 , it was hard to find which is the issue, i have used the  curl.exe -s -X POST https://learn-mcp-step-01.asad-learn.workers.dev/mcp -H "content-type: application/json" -H "accept: application/json, text/event-stream" -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}' in cmd. I am willing to learn more mcp related things