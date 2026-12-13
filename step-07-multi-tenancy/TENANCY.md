# Tenancy decision record: Stockroom sales assistant

**Decision:** most companies share one Neon database and are kept apart by **row-level security**; an **enterprise** company gets its **own Neon database**. One tenant router chooses, and no tool knows which.

## The three isolation models

| | Shared schema + RLS | Schema per tenant | Database per tenant |
| --- | --- | --- | --- |
| **How it works** | One set of tables, every row has `org_id`, Postgres filters by `current_setting('app.tenant_id')` | One Postgres schema per company in one database | One Neon database (or project) per company |
| **Isolation strength** | Strong if every policy is right and no role bypasses RLS; one bug can expose many companies | Medium: a missing `search_path` or schema prefix crosses companies | Strongest: no query can reach another company's rows |
| **Cost per company** | Lowest | Low, but catalog size grows with every schema | Highest (one database each, one connection pool each) |
| **Migrations** | Once | Once per schema, thousands of times | Once per database (a script must reach all of them) |
| **Connections** | One pool | One pool, `search_path` per request | One Hyperdrive config per database (a hard limit on Workers bindings) |
| **Noisy neighbour** | Possible (shared compute) | Possible | None |
| **Per-company backup, residency, deletion** | Hard (rows are mixed) | Medium | Easy |
| **Fits** | Small and mid-size customers | Rarely worth it here | Enterprise contracts that demand isolation, residency or their own backups |

**Why this mix:** Stockroom's customers are small distributors and retailers, so shared tables keep the price low. A larger customer will ask for a dedicated database in the contract, so the server can offer one without changing tool code. Schema per tenant is skipped: it gives most of the migration cost of database-per-tenant and less isolation.

## How the pieces fit

1. **Tenant module** ([src/tenant.ts](src/tenant.ts)) turns the verified token into `{orgId, userId, role, tier}` once per request. The company comes only from the token claim. Membership and role are re-checked in the auth database on every request, so removal or demotion applies to the next call. No tool takes a company or user ID as input.
2. **Tenant router** ([src/router.ts](src/router.ts)) maps the company's tier to a database. The `tenants` table (in the shared database, read-only for the Worker) holds `org_id`, `tier` and the binding name. The name is only a lookup key into a fixed list in the code, so a row cannot point the Worker at an arbitrary binding. An enterprise company whose database is missing gets an error, never the shared database.
3. **One door to data:** `forTenant(orgId, fn)` ([src/db.ts](src/db.ts)) opens a transaction and sets `app.tenant_id` for that transaction only. It is used for both tiers, so RLS also protects the dedicated database (defence in depth).
4. **Same migrations everywhere:** `npm run migrate` applies `db/migrations/*.sql` to the shared database and, if `NEON_ENTERPRISE_OWNER_URL` is set, to the dedicated one. Each database records what ran in its own `schema_migrations` table.
5. **Names carry the company:** `tenantKey(ctx, ...)` gives `org:<orgId>:...` for KV; `tenantObjectName(ctx)` gives `org:<orgId>:user:<userId>` for later Durable Objects; `TenantEnvelope` (`orgId`, `userId`, `requestId`) is what queue messages and Workflow runs will carry.

## Every place the server touches company data

| Place | What | How the company is applied | Proven by |
| --- | --- | --- | --- |
| Neon `orders`, `order_items`, `customers`, `products`, `categories` and the `staging` tables | Sales data | `org_id` in every key; forced RLS; `forTenant` | `test/db/rls.test.ts` (data matrix), `tests/tenancy` |
| Neon `company_settings` | Currency, fiscal year start, sales threshold | RLS + `WHERE org_id = $1` | `tests/tenancy` |
| Neon `tenants` | Tier and database binding per company | RLS; connector role can only read | `tests/tenancy` ("registry cannot be changed") |
| Workers KV `SETTINGS` | Cached settings, 60 s | Key `org:<orgId>:settings` through `tenantKey`; cleared on update | `tests/tenancy` (KV keys) |
| D1 `member`, `organization`, `invitation` | Companies and roles (auth data) | Every query names the company in the `WHERE`; the company comes from the token | `test/company.test.ts` |
| D1 session / consent records | The company the user picked at connect time | Stored by Better Auth, put in the token claim | `test/auth.test.ts` |
| Hyperdrive | Pooled connections | Query caching is **off** | configuration (`--caching-disabled`) |
| Logs | Errors from `forTenant` | Only the SQLSTATE code, never row values | code review |
| Tool inputs and outputs | What the model sends and receives | No tool accepts `orgId`, `userId` or SQL | `test/auth.test.ts` (schema check) |
| MCP resources and prompts | None in this server since step 05 | If added, URIs must be built from the token's company | n/a |

## Attacks tried (`tests/tenancy/`)

| Attack | Expected | Result |
| --- | --- | --- |
| Guessed order IDs of another company, in the shared and the dedicated database | Nothing returned | blocked |
| A query with its `WHERE` clause removed | Only my own company's rows (RLS) | blocked, both tiers |
| A query run without setting the company | Nothing returned (fails closed) | blocked |
| Writing a row for another company | Refused | blocked |
| Guessed KV keys and a forged key part (`x:org:other:...`) | Own key only; forged part rejected | blocked |
| Switching to a company the user does not belong to | 403 | blocked |
| Access after the user is removed or demoted | Next call refused or lowered | blocked |
| An enterprise company with no dedicated database bound | Error, no fallback to shared | blocked |
| A member calling an admin tool | 403-style error | blocked |
| Changing the tenant registry through the connector role | Permission denied | blocked |

## Test results

`npm test` ran **92 tests, all passing**, on PGlite (a real Postgres engine in-process) and the Workers test runtime. This is **not** a test against a real Neon database or Hyperdrive; fill in the section below after you run the checks on your deployed server.

### My own checks on the deployed server

- Companies used: _name the shared one and the dedicated one_
- _Date and what you tried in Claude and ChatGPT, and what you saw_

## Known limits

- A company is chosen when the user connects. To work in another company, disconnect and reconnect.
- `HYPERDRIVE_ENTERPRISE` is **one** binding, so this server supports one dedicated database. More need more bindings added to the fixed list in `src/router.ts` (and `wrangler.jsonc`).
- An invitation does not send an email; it becomes a membership the next time that email signs in.
- RLS cannot protect against a role with `BYPASSRLS` or a superuser connection. The migrations create the connector role without it, and `create-connector-role` warns if a role could bypass.
