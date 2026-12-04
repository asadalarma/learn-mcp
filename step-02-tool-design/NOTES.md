# Step 02 notes

**Live `/mcp` URL:** _not deployed yet. After `npm run deploy`, put `https://learn-mcp-step-02.<your-subdomain>.workers.dev/mcp` here._

## What this server does

Four tools over Workers KV (binding `NOTES`): `list_notes`, `get_note`, `create_note`, `delete_note`. Every result has text and `structuredContent`. Errors tell the model what to try next. See [COMPARISON.md](COMPARISON.md) for the bad-vs-good design.

Notes are shared by everyone who connects: there are no users yet (that comes in step 4), so don't store anything private.

## Run, test, deploy

```bash
npm install
npm run dev          # local KV is simulated, nothing to create
npm run typecheck
npm test
npx wrangler login
npm run deploy       # creates the NOTES KV namespace if it is missing
```

If deploy doesn't create it, run `npx wrangler kv namespace create NOTES` and put the id it prints in `wrangler.jsonc` under `kv_namespaces`.

## Five prompts to try in Claude and ChatGPT

1. "What notes do we have?" (should call `list_notes`)
2. "Save a note: called Ali at Karachi Foods, wants a price list on Friday. Tag it pricing." (`create_note`)
3. "Show me the full text of the Karachi Foods note." (`list_notes`, then `get_note`)
4. "Remind me to follow up with Ali: add a follow-up note." (`create_note` with tag followup)
5. "Delete the Karachi Foods note." (`list_notes`, then `delete_note`; the host should ask first)

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own._

Learned: mcp url calling notes , saving or creating and deleting
Hard: On chatgpt secong mcp url is not working because of the first was connected
Next: I will learn how to write better notes for prompt descriptions so the model picks the right tool.
