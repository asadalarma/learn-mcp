# Step 07 notes

**Live `/mcp` URL:** _not deployed yet. After deploy, put `https://learn-mcp-step-07.<your-subdomain>.workers.dev/mcp` here._

The decision record, the list of places that touch company data, and the attacks tried are in [TENANCY.md](TENANCY.md).

## What changed from step 06

| Before (step 06) | Now (step 07) |
| --- | --- |
| `src/identity.ts` read the company and role | `src/tenant.ts`: the same, plus tier, `tenantKey`, `tenantObjectName` and `TenantEnvelope` |
| One database | `src/router.ts`: shared database (RLS) or one dedicated enterprise database, chosen from a `tenants` table. Tools never see which |
| 6 tools | 12: adds `list_my_companies`, `get_company_settings`, `update_company_settings`, `list_company_members`, `invite_member`, `remove_member` |
| No per-company settings | `company_settings` in Neon (RLS), cached in KV as `org:<orgId>:settings` and cleared on update |
| One migration target | `npm run migrate` applies the same files to every tenant database |

## Setup, in order

1. **Neon branch `step-07`** from `step-06` (Branches, **Create branch**, parent `step-06`). Optionally a `dev` branch.
2. **Dedicated database.** Make a second Neon project (or a separate database) for the enterprise company. This is the "database per tenant" tier.
3. **Local settings.** Copy `.dev.vars.example` to `.dev.vars`. Set `NEON_OWNER_URL` (shared) and `NEON_ENTERPRISE_OWNER_URL` (dedicated), both **owner** strings.
4. **Migrate both:** `npm install`, then `npm run migrate`. You should see migrations `0001` to `0007` applied on the dedicated database (all seven) and `0007` on the shared one.
5. **Connector login role on both** (PowerShell):
   ```powershell
   $env:CONNECTOR_PASSWORD = "a-long-random-password-here"
   npm run create-connector-role
   npm run create-connector-role -- --db enterprise
   ```
   Put the printed strings in `.dev.vars` as `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` and `..._HYPERDRIVE_ENTERPRISE`.
6. **Companies.** Find company ids: `npx wrangler d1 execute AUTH_DB --remote --command "SELECT id, name FROM organization"`. Seed data and register the tier:
   ```powershell
   npm run seed -- <shared-org-id>
   npm run seed -- <enterprise-org-id> --db enterprise
   npm run register-tenant -- <enterprise-org-id> enterprise HYPERDRIVE_ENTERPRISE
   ```
   (A company with no `tenants` row is shared.)
7. **Hyperdrive, two configs** (direct hosts, not `-pooler`, caching off):
   ```powershell
   npx wrangler hyperdrive create learn-mcp-step-07 --caching-disabled --connection-string="postgresql://stockroom_connector:PASSWORD@<shared-host>/neondb?sslmode=require"
   npx wrangler hyperdrive create learn-mcp-step-07-enterprise --caching-disabled --connection-string="postgresql://stockroom_connector:PASSWORD@<dedicated-host>/neondb?sslmode=require"
   ```
   Paste the two ids into `wrangler.jsonc`.
8. **Secrets:** `BASE_URL`, `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` with `npx wrangler secret put NAME`. Add `https://learn-mcp-step-07.<subdomain>.workers.dev/api/auth/callback/github` to your GitHub OAuth app.
9. `npm run deploy` (it creates the `SETTINGS` KV namespace if needed), then add `<url>/mcp` as a **new** connector in Claude and ChatGPT.
10. **Check it:** connect as a member of each company (a second GitHub account makes this easy). Ask "Which companies am I in?", "Show our settings", then as an admin "Set the currency to EUR". As a member, try "Invite x@example.com" and read the refusal.

## What I tested, and what I did not

- `npm test` runs **92 tests**: Worker tests (tools, tenant resolution, company tools against D1) and SQL tests in Node on PGlite, including `tests/tenancy/` with two companies, one in a shared database and one in a separate dedicated database.
- **Not tested:** a real Neon branch, a real second Neon database, Hyperdrive, a deployed Worker, or a real sign-in. The multi-database migration script, `register-tenant`, and `routerFromEnv` run against real databases for the first time when you do.
- **Per-company SSO** (the optional prompt) was not built. Do it in your own thread if you want it.
- Run `npm test` from PowerShell or Command Prompt on Windows, not Git Bash.

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own._

Learned:What are the three ways to separate companies' data, and why did we pick shared tables with row-level security for most and a dedicated database for enterprise?
Hard: NEON_OWNER_URL was not correct after copying from step-06
Next: I will learn multitenancy for different companies