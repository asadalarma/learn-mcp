# Step 05 notes

**Live `/mcp` URL:** _not deployed yet. After deploy, put `https://learn-mcp-step-05.<your-subdomain>.workers.dev/mcp` here._

## What changed from step 04

- **Business data moved to Neon Postgres.** The server reaches it with Neon's HTTP driver (`@neondatabase/serverless`), using the secret `NEON_DATABASE_URL`. The KV notes tools, resources and prompt are gone, and so is the `NOTES` binding.
- **Auth stays in D1.** `wrangler.jsonc` still points `AUTH_DB` at the same D1 database as step 04, so the same GitHub sign-ins and companies keep working. The Worker is new (`learn-mcp-step-05`), so it has its own URL, and your GitHub OAuth app needs that URL as a callback (see Deploy).
- **Three read-only tools**, each using the company from the verified token and never taking SQL or a company as input:
  - `describe_schema`: tables, columns, keys and constraints.
  - `answer_business_question`: one of ten named questions, each a fixed parameterized query (`WHERE org_id = $1`).
  - `compare_designs`: the same question on the flat spreadsheet and the normalized tables, plus counts of the anomalies.

## The design, one normal form at a time

The spreadsheet is `staging.flat_sales` (migration `0001`): one row per order line, with the customer's name, email and city and the product's name, category and price repeated on every row.

### Anomalies in the flat table

- **Update anomaly:** Lahore Traders moved to Gujrat in August. Rows before and after disagree, so the same customer has two cities and revenue by city splits in two. Fixing it means updating many rows, and missing one leaves a contradiction.
- **Insert anomaly:** you cannot record a new product until someone buys it, because a product only exists inside a sale row.
- **Delete anomaly:** delete a customer's only order and you also lose the fact that the customer or the product exists.
- **1NF break:** five rows have two products in one cell, like `Pen box; Notebook pack`, with no price.

### 1NF (migration `0002`): one value per cell

The rule: each cell holds one value, no repeating groups. The rows with `;` break it. The fix splits them into one row per order and product (`staging.sales_1nf`), looking up the missing price and category from the closest sale of the same product. The key becomes composite: `(org_id, order_id, product_name)`.

### 2NF (migration `0003`): depend on the whole key

The rule: with a composite key, every other column depends on all of it. `order_date` and the customer columns depend only on `order_id`, and `product_category` depends only on `product_name`. Each is half the key. The fix: `orders_2nf`, `products_2nf` and `order_lines_2nf`, which holds only what needs both (quantity and price).

### 3NF (migration `0004`): no non-key depends on a non-key

The rule: each fact is stored once, in the table it describes. In `orders_2nf`, `customer_city` depends on the customer (`order_id → customer_email → customer_city`), a chain through a non-key column. In `products_2nf` the category is repeated for every product. The fix: `customers` and `categories` get their own tables. A customer now has exactly one city, their most recent.

### The copy kept on purpose

`order_items.unit_price` repeats the product's price at the time of sale. That breaks 3NF deliberately: the `products` table has no price column at all, so a later catalog price change cannot rewrite what a customer was charged. A test checks this.

### The company is in every key

Every table has `org_id`, and it is part of every primary key and every foreign key, for example `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. A row can never point at another company's row, and a test tries it. Row-level security, which makes the database itself refuse cross-company reads, comes in step 6. Until then the fixed queries enforce `org_id = $1`.

```mermaid
erDiagram
  categories ||--o{ products : "has"
  customers ||--o{ orders : "places"
  orders ||--|{ order_items : "contains"
  products ||--o{ order_items : "sold as"
  categories { text org_id PK  int category_id PK  text name }
  customers { text org_id PK  int customer_id PK  text name  text email  text city }
  products { text org_id PK  int product_id PK  int category_id FK  text name }
  orders { text org_id PK  int order_id PK  text order_number  int customer_id FK  date order_date }
  order_items { text org_id PK  int order_id PK  int product_id PK  int quantity  numeric unit_price }
```

## What I tested, and what I did not

- `npm test` runs 51 tests: the Worker tests in the Workers runtime (401, role lookup, tool wiring, the fetch guard) and the SQL tests in Node against **PGlite**, a real Postgres engine in-process. They cover the migrations (nothing lost from flat to 3NF), the constraints, the seed script, all ten questions, the empty-company case, `compare_designs` and `describe_schema`.
- **I have not run anything against a real Neon database** or deployed this step. The queries are plain Postgres and run on PGlite, but the Neon HTTP driver, the migration runner and the seed script (which use a real connection) are untested until you run them.
- On Windows, run `npm test` from PowerShell or Command Prompt. In Git Bash the lower-case drive letter in the working folder (`g:` instead of `G:`) makes the SQL tests fail with "failed to find the runner".

## Setup and deploy

1. **Neon:** create a project in the Neon console. Make a branch named `step-05` and a `dev` branch from it. Copy the connection string for `dev` first.
2. **Local:** copy `.dev.vars.example` to `.dev.vars` and fill in the values, including `NEON_DATABASE_URL`.
   ```bash
   npm install
   npm run migrate          # applies db/migrations/*.sql once each, in order
   ```
3. **Load sample data into your company.** Find your company id, then seed it:
   ```bash
   npx wrangler d1 execute AUTH_DB --remote --command "SELECT id, name FROM organization"
   npm run seed -- <your-org-id>
   ```
4. **Fresh branch check:** point `NEON_DATABASE_URL` at the `step-05` branch and run `npm run migrate` again, then `npm run seed -- <your-org-id>`. The README asks that the migrations run cleanly on a fresh branch.
5. **GitHub OAuth app:** add `https://learn-mcp-step-05.<subdomain>.workers.dev/api/auth/callback/github` as the callback (GitHub allows one per app, so make a second app, or change the callback of the first one).
6. **Secrets:**
   ```bash
   npx wrangler secret put BASE_URL               # https://learn-mcp-step-05.<subdomain>.workers.dev
   npx wrangler secret put BETTER_AUTH_SECRET
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put NEON_DATABASE_URL      # the step-05 branch string
   ```
7. `npm run deploy`, then connect `<url>/mcp` in Claude and ChatGPT with fresh connectors and new names.

## Prompts to try

1. "Explain the design of the sales database." (`describe_schema`)
2. "What was our revenue each month?" (`answer_business_question`: `monthly_revenue`)
3. "Who are our top 5 customers?" (`best_customers`)
4. "Which product category earns the most?" (`revenue_by_category`)
5. "Why did the old spreadsheet show one customer in two cities?" (`compare_designs`)

## Reflection

_Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own._

Learned: First , second , third normal form i-e org_id is in every key
Hard: The github redirect uri is not associated error, setting up neon project and its branches
Next: I will learn how to use relational databases in project