# Step 03 notes

**Live `/mcp` URL:** _not deployed yet. After `npm run deploy`, put `https://learn-mcp-step-03.<your-subdomain>.workers.dev/mcp` here._

## What changed from step 02

The four notes tools stay. The same notes are now also reachable as:

- **Resources:** one template, `note://{id}`. `resources/list` returns one entry per note (up to 100), and `resources/read` returns that note's text. The id in the URI is validated like tool input.
- **A prompt:** `summarize_notes`, with an optional `tag` (an enum). It tells the model to call `list_notes`, read each note with `get_note` (or the resource), and summarize.
- **A list-changed notification:** `create_note` and `delete_note` call `handler.notify.resourcesChanged()`.

This step has its own KV namespace (no id in `wrangler.jsonc`, so Wrangler makes a fresh one on deploy). Step 02's notes are not shared with it.

## Why the notification only reaches some clients

The handler is stateless: there are no sessions. A notification only reaches clients that hold an open `subscriptions/listen` stream, and only on the copy of the Worker that holds that stream. Other clients are not told, and simply call `resources/list` again when they need the list. That's fine here, because a note list is cheap to re-read. If you needed guaranteed live updates you would need shared state, which is out of scope for this step.

## Why prompts are rarely used, and how a skill differs

A prompt is chosen **by a person** (usually from a slash menu), only works in clients that show prompts, and is one fixed message. Many clients never added good support, and the MCP maintainers say prompts have mostly fallen out of use. A skill served over MCP (step 10) is chosen **by the model**, loads only when the task needs it, can carry several files, and doesn't depend on a prompt menu, so it works across more clients.

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes`, `get_note` | Tool | The model decides when it needs notes. Works in every client. |
| `create_note`, `delete_note` | Tool | They change data, so the model needs annotations and the host needs confirmations. A resource is read-only. |
| `note://{id}` | Resource | A rep attaches a specific note on purpose. The app or user chooses it. |
| `summarize_notes` | Prompt (for now) | One repeated request a person starts. **Would move** to a skill in step 10. |

Anything that must work in ChatGPT today should also exist as a tool, because client support for resources and prompts varies.

## Run, test, deploy

```bash
npm install
npm run dev
npm run typecheck
npm test
npx wrangler login
npm run deploy
```

## Try it

1. **MCP Inspector** (always works): `npx @modelcontextprotocol/inspector`, connect to your `/mcp` URL, then open the **Resources** and **Prompts** tabs. List resources, read one, then get `summarize_notes`.
2. **Claude (claude.ai / Desktop):** in a chat, use the plus menu to add from the connector, pick a note resource, then ask "What does this note say?". Run `summarize_notes` from the same menu.
3. **ChatGPT:** check whether it shows resources or prompts at all and write down what you see here. If it doesn't, say so: that's an acceptable result for this step.

## What I saw in each client

_Fill in: which client showed resources, which showed prompts, and which showed neither._
Claude show the resouces and prmopt and chatgpt showed nothing

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own._

Learned: how to call prompt using tag , and how to use resources
Hard: On chatgpt nothing happens after connecting with third mcp url from thr connectors or plugins
Next: I will learn how to use prompt and resources for future development.