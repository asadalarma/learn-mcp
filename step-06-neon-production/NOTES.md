# Step 06 notes

**Live `/mcp` URL:** _not deployed yet. After deploy, put `https://learn-mcp-step-06.<your-subdomain>.workers.dev/mcp` here._

## What changed from step 05

| Before (step 05) | Now (step 06) |
| --- | --- |
| Neon HTTP driver, one fetch per query, the Worker held the Neon connection string | `pg` through **Hyperdrive**. The Worker holds no database password: Hyperdrive supplies the connection string |
| Connected as the owner role, queries filtered only by `WHERE org_id = $1` | Connects as **`stockroom_connector`** (a member of `stockroom_app`): read, plus insert on `orders` and `order_items`. No schema changes, no UPDATE, DELETE or TRUNCATE, no BYPASSRLS |
| App code was the only guard | **Row-level security forced** on every table with an `org_id`, so the database refuses cross-company reads and writes even if a query forgets its `WHERE` |
| Three read tools | Six tools: the three from step 05, plus `list_orders`, `get_sales_summary`, `create_order` |

The tools reach data only through `forTenant(orgId, fn)` in [src/db.ts](src/db.ts): one transaction, `set_config('app.tenant_id', $1, true)` with the company from the verified token as a parameter, the tool's queries, then commit. The `true` makes the setting last for that transaction only, so a pooled connection can never carry one company into the next request.

## New and changed pieces

- **Migration `0005`** adds `products.list_price` (backfilled from each product's latest sale). `create_order` copies it onto the sale as `unit_price`, and a test proves a later catalog price change does not rewrite old orders.
- **Migration `0006`** creates the `stockroom_app` group role, grants only what the tools need, removes `TRUNCATE` from everyone (row-level security does not cover it), and enables, forces and adds a `USING` + `WITH CHECK` policy on all ten tables that have an `org_id` (including the `staging` ones).
- **`list_orders`**: filters on date range, customer name and product name, and keyset pagination (`nextCursor`). The cursor is just the last order id, validated as a number; RLS still filters every row. `%` and `_` in a filter match literally.
- **`get_sales_summary`**: totals by month, product or customer in a date range.
- **`create_order`**: validated with Zod (real email, real date, 1 to 20 distinct products, quantity 1 to 1000). The order and all its items are inserted in one transaction. Failures say what to do next. A database error returns a generic message, never row values.

## Closing the gaps row-level security leaves (lesson 19.10)

| Gap | How it is closed here |
| --- | --- |
| Keys that reveal another company | `org_id` is in every primary and foreign key, so a row cannot point at another company's row |
| Error messages that confirm a row exists | A missing customer and another company's customer give the same message (tested) |
| Roles that skip RLS | `stockroom_app` has no `BYPASSRLS`; the table owner is `FORCE`d; `create-connector-role` warns if a role could bypass |
| `SECURITY DEFINER` functions, views | None exist (tested). A view or materialized view would fail the test |
| `TRUNCATE` | Revoked from the connector and from everyone else |
| Caches | Hyperdrive query caching is **off** (`--caching-disabled`): a cache that does not see the company setting could return another company's rows |
| Logs | `forTenant` logs only the SQLSTATE error code, never a message that could contain row values |

## The data matrix (lesson 19.12)

[test/db/support.ts](test/db/support.ts) `runMatrix` acts as one company against every table that has an `org_id` and tries to: read the other company's rows, read with a wrong or empty company, update or delete the other company's rows, and insert a row for the other company. It also runs every tool function and fails if the other company's marker (`GLOBEX-ONLY`, `ACME-ONLY`) appears, or if a tool that should return the company's own data returns nothing. A clean database must report no violations, and three **planted bugs** must each be caught:

1. a tool with no `WHERE` clause on a table whose RLS is off (caught as a read leak),
2. an insert policy whose `WITH CHECK` is just `true` (caught as a cross-company write),
3. a query that runs without setting the company (it fails closed and sees nothing, which the matrix notices because the company's own data is missing).

## What I tested, and what I did not

- `npm test` runs 70 tests: the Worker tests in the Workers runtime and the SQL tests in Node against **PGlite**, which acts as the real `stockroom_app` role (`SET LOCAL ROLE`) so the policies, grants and privileges are genuinely exercised.
- I confirmed the Worker bundles with `pg` and answers `/mcp` with 401 locally.
- **Not tested:** anything against a real Neon branch, a real Hyperdrive, or a deployed Worker. The `pg`-over-Hyperdrive code in `hyperdriveTenantDb`, `create-connector-role.mjs` and the migration of a real branch run for the first time when you do. One thing PGlite cannot show: on Neon the owner role has BYPASSRLS, which is why migrations and seeding still work with `FORCE`.
- On Windows, run `npm test` from PowerShell or Command Prompt, not Git Bash (the lower-case drive letter breaks the SQL tests).

## Setup, in order

1. **Neon branch.** Create `step-06` from your `step-05` branch in the Neon console (Branches, **Create branch**, parent `step-05`). Optionally a `dev` branch from `step-06`.
2. **Local settings.** Copy `.dev.vars.example` to `.dev.vars`. Set `NEON_OWNER_URL` to the **owner** string for your `dev` branch (or `step-06`).
3. **Migrate:** `npm install`, then `npm run migrate`. It applies `0005` and `0006` (step 05's four are already on this branch).
4. **Create the connector login role** (it needs a password you choose; in PowerShell):
   ```powershell
   $env:CONNECTOR_PASSWORD = "a-long-random-password-here"
   npm run create-connector-role
   ```
   It prints a connection string with `<password>` for you to fill in. Put that in `.dev.vars` as `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`.
5. **Seed your company** if this branch has no data for it: `npm run seed -- <your-org-id>`.
6. **Hyperdrive for production** (use the `step-06` branch's **direct** host, not the `-pooler` one, because Hyperdrive pools for you):
   ```powershell
   npx wrangler hyperdrive create learn-mcp-step-06 --caching-disabled --connection-string="postgresql://stockroom_connector:PASSWORD@ep-xxxx.region.aws.neon.tech/neondb?sslmode=require"
   ```
   Copy the `id` it prints into `wrangler.jsonc` (replace `REPLACE-WITH-YOUR-HYPERDRIVE-ID`).
7. **Secrets** (no Neon string needed any more): `BASE_URL`, `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` with `npx wrangler secret put NAME`. Add `https://learn-mcp-step-06.<subdomain>.workers.dev/api/auth/callback/github` to your GitHub OAuth app.
8. `npm run deploy`, then add `<url>/mcp` as a **new** connector in Claude and ChatGPT.
9. **Confirm Hyperdrive is used:** in the Cloudflare dashboard open Storage and databases, then Hyperdrive, then `learn-mcp-step-06`, and look at the connection and query metrics after a few tool calls. With `npx wrangler tail learn-mcp-step-06` you should see no `db error` lines.

## Prompts to try

1. "Show me the 10 newest orders." Then "next page." (`list_orders` with the cursor)
2. "Find orders for Karachi Foods in March." (`list_orders` with a customer and dates)
3. "Revenue by product for the second half of 2025." (`get_sales_summary`)
4. "Create an order for orders@karachifoods.example: 3 Pen box and 2 Hammer." (`create_order`)
5. "Now show the newest orders again." (the new order appears first)

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own._

Learned: Hyperdrive pools connections for Workers.
Hard: the connector role (it has to be created with SQL, not in the Neon console)
Next: I will learn to use normalization , branching in neon console and connector role in future