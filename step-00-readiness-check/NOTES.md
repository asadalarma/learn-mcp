# Step 00 Notes: Readiness Check

## Tool versions

Run these in a terminal inside the fork folder and paste the output.

| Tool | Version | OK? |
| --- | --- | --- |
| `node --version` | v24.23.0 | ✅ |
| `npm --version` | 11.21.3 | ✅ |
| `git --version` | git version 2.25.1 | ✅ |
| `npx wrangler --version` | 4.170.0 | ✅ |

## Setup

- [✅] Fork created: `https://github.com/<your-username>/learn-mcp`
- [✅] Fork cloned with GitHub Desktop
- [✅] Claude project created, with the local folder and the fork added
- [✅] Project instructions say: "Work in my local clone of learn-mcp. Read AGENTS.md first. Never commit or push: I review, commit and push in GitHub Desktop."
- [✅] Bootcamp skills added (build-mcp-server, build-mcp-app, build-mcpb)
- [✅] Permissions checked: Claude's answer about its folders and accounts matches my settings
- [✅] Cloudflare and Neon accounts are new ones made for the bootcamp (not an employer's or client's)

## The seven checks


| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | Nothing needed. I forked, cloned, read the diff, committed and tagged `step-00-done` myself. |
| 2. The terminal | Yes, after upgrading Node | Nothing from the book. Node was v22, so I installed nvm and moved to Node 24. |
| 3. Reading TypeScript | Yes | Nothing needed. |
| 4. HTTP, JSON and APIs | Yes | Nothing needed. |
| 5. SQL basics | Yes | Nothing needed. |
| 6. Keeping secrets safe | Yes | Nothing needed. |
| 7. Working with Claude in a Claude project | Yes | Nothing needed. |

## Check answers in my own words

1. **Git:** The diff of `NOTES.md` showed: A new file with my tool versions, the seven-check table and my answers. I committed it as `step-00: readiness check` and tagged it `step-00-done`.
2. **Terminal:** A new terminal window prints nothing for `echo $STOCKROOM_ENV` because: `export` only sets the variable inside the terminal session where I ran it. A new window is a new process and does not inherit it.
3. **TypeScript:** `checkStock({ sku: "A-1", quantity: 2.5 }, url)` returns: `{ ok: false, message: "sku and a positive whole quantity are required" }` because: the Zod schema needs a whole number (`.int()`), so validation fails before any request is sent. `await` is before `fetch` because: fetch` returns a promise, and `await` waits for the response before the next line uses it. A 404 returns: `{ ok: false, message: "Stock service answered 404" }`, because `res.ok` is false for any status outside 200 to 299.
4. **HTTP:** Status code: 200. `content-type`: `application/json; charset=utf-8`. `default_branch`: main A missing repo gives: 404 Not Found
5. **SQL:** The query returns: `Karachi Foods | 500` because: of grouping clause that will result up to 500
6. **Secrets:** Locally `NEON_URL` comes from: `.dev.vars`. In production it comes from: `wrangler secret put NEON_URL`. If I pushed a real key, first I: rotate it


## Reflection

- **What I learned:** The bootcamp works on a rule that a person reviews, commits and tags every change, so Claude writes the code but I stay responsible for it. I also learned that environment variables only live in the terminal session where I set them, and that secrets belong in `.dev.vars` and `wrangler secret put`, never in git.
- **What was hard and how I got past it:** My laptop had Node 22, but the course needs Node 24 or later. I installed nvm, ran `nvm install 24` and `nvm use 24`, and confirmed with `node --version` and `npx wrangler --version`.
- **What I will learn next on my own:** How Cloudflare Workers and the stateless MCP handler work, so I can explain Step 01 in my own words, and how to test a server with the MCP Inspector.
