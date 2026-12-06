# Step 04 notes

**Live `/mcp` URL:** _not deployed yet. After deploy, put `https://learn-mcp-step-04.<your-subdomain>.workers.dev/mcp` here._

## What this step adds

- **Sign-in:** Better Auth runs inside the Worker as the OAuth server (`/api/auth/*`), with GitHub as the sign-in method and D1 (`AUTH_DB`) for users, sessions, companies and OAuth records.
- **Companies and roles:** the organization plugin. A first sign-in creates a personal company that the user owns. Roles are `owner`, `admin`, `member`.
- **Company choice:** after sign-in, `/select-organization` lets the person pick a company. The choice is stored as the consent reference and put in the access token as the claim `https://stockroom.example/org_id`. There is no tool to switch company.
- **Protected `/mcp`:** `requireMcpAuth` checks the token's signature, issuer, audience (this server's `/mcp` URL), expiry and the `mcp:tools` scope. Without a token it returns 401 with the discovery header.
- **Identity per request:** `src/identity.ts` reads the user from the verified token and the company from the claim. It then looks up the **role in the database on every request**, so removing or demoting someone applies on their next call.
- **Per-user notes:** every KV key is `org:<orgId>:user:<userId>:note:<id>`, built in one place (`notePrefix`). No tool takes a company or user id as input.
- **Admin tool:** `list_company_members`, for admins and owners only. Members get a 403-style error.
- **Client registration:** Client ID Metadata Documents (CIMD) through Better Auth's `cimd` plugin. Dynamic Client Registration is **not** enabled.

## How the flow works

1. A client calls `/mcp` with no token and gets `401` plus `WWW-Authenticate: ... resource_metadata=...`.
2. It reads `/.well-known/oauth-protected-resource/mcp`, then the authorization server metadata at `/.well-known/oauth-authorization-server/api/auth`.
3. It sends the user to `/api/auth/oauth2/authorize`, which sends them to `/sign-in`, then `/select-organization`, then `/consent`.
4. The client exchanges the code for a token bound to this server (`aud`) and calls `/mcp` with it.

## Which client registration do Claude and ChatGPT use?

_I could not check this from here. Write down what you see: in the Better Auth `oauthClient` table in D1, a CIMD client has `clientDiscoveryId = 'cimd'` and an `https://` client id; a registered client does not._ If a client only supports Dynamic Client Registration, the connector will fail to register. The fallback is `allowDynamicClientRegistration` in `src/auth.ts`, with the risks Better Auth documents.

## Limits you should know about

- **CIMD fetch is not pinned to a DNS answer.** Better Auth asks for "resolve once and connect to that address". Workers cannot do that. `src/guarded-fetch.ts` instead allows only HTTPS to public DNS names (no IP addresses, no single-label or internal-looking hosts, no credentials, no redirects, GET/HEAD only, 5 second timeout), and Cloudflare does not let Workers reach private ranges. That is weaker than pinning. Decide whether it is enough for your client.
- **Not tested end to end.** The tests cover the 401, identity lookup, isolation and the fetch guard. I have not run a real GitHub sign-in or a real Claude or ChatGPT connection, because they need your GitHub app and deployed URL.
- **List-changed notifications are not per company.** `resourcesChanged()` tells every open listen stream. It carries no note data, and a client re-reads with its own token, so nothing leaks.
- **Optional prompt 9 (SSO, Enterprise-Managed Authorization) was not done.** `@better-auth/sso` is not installed. Do it in your own thread if you want it.

## Deploy checklist

```bash
cd step-04-auth
npm install
npx wrangler login
npx wrangler d1 create learn-mcp-step-04-auth      # paste the database_id it prints into wrangler.jsonc
npx wrangler d1 migrations apply AUTH_DB --remote
npx wrangler kv namespace create NOTES             # paste the id into wrangler.jsonc if deploy does not
```

1. **Create a GitHub OAuth app** (GitHub, Settings, Developer settings, OAuth Apps). Homepage: your Worker URL. Callback URL: `https://learn-mcp-step-04.<subdomain>.workers.dev/api/auth/callback/github`.
2. **Set secrets** (never commit them):
   ```bash
   npx wrangler secret put BETTER_AUTH_SECRET     # openssl rand -base64 32
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put BASE_URL               # https://learn-mcp-step-04.<subdomain>.workers.dev  (no trailing slash)
   ```
3. `npm run deploy`.
4. Check `curl -i -X POST <url>/mcp` returns 401, and `<url>/.well-known/oauth-protected-resource/mcp` returns JSON.
5. Add `<url>/mcp` as a connector in claude.ai / Claude Desktop and in ChatGPT, sign in with GitHub, pick your company, allow. Then ask: "Save a note: ...", "What notes do I have?".
6. Sign in with a **second GitHub account** and check it sees none of the first account's notes. Save that as a screenshot.

Local work: copy `.dev.vars.example` to `.dev.vars`, run `npx wrangler d1 migrations apply AUTH_DB --local`, then `npm run dev`.

## Security review (prompt 8)

Checked in `src/` and fixed where noted:

| Area | Result |
| --- | --- |
| Token validation | Signature, issuer, audience, expiry and scope are checked by `requireMcpAuth` against this server's own JWKS. Opaque tokens are rejected. |
| Company from the client | Never. It comes only from the verified token claim, and membership is re-checked in D1 each request. |
| Redirect URIs | Validated by Better Auth against the client's registered or CIMD-published list. The signed `oauth_query` stops tampering on our pages. |
| Consent page | Verifies the signature before rendering, shows only the client id host and redirect host (client names and logos are self-claimed, so not shown), no remote images, all text HTML-escaped, nonce CSP. |
| Secrets | In Wrangler secrets and `.dev.vars` (ignored by git). Only `.dev.vars.example` is committed. |
| Refresh tokens | `refreshTokenReuseInterval: 0`, so a rotated token cannot be replayed. |
| JWT plugin `/token` | Disabled, so session JWTs cannot be used as access tokens. |
| CORS | The auth routes and `/mcp` set none ourselves. `requireMcpAuth` exposes only `WWW-Authenticate`. Pages send `frame-ancestors 'none'`. |
| SSRF through CIMD | Reduced by `guarded-fetch.ts`, not eliminated (see Limits). |
| Rate limiting | Better Auth's default limits apply, keyed on `cf-connecting-ip`. Not tuned. |
| Tests | `npm test` covers 401, role lookup, removal, cross-user and cross-company isolation, the admin tool and the fetch guard. |

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own._


Learned: how to use mcp url as oauth for authentication
Hard: connected with chatgpt , i created an sso auth but notes are not working on chatgpt
Next: I will learn how to use sso for different direction of implementation
