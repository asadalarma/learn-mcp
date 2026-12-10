import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantDb } from "./db";
import type { Identity } from "./identity";
import { CreateOrderInput, ListOrdersInput, SummaryInput, createOrder, listOrders, salesSummary } from "./orders";
import { CompareSchema, QuestionSchema, answerQuestion, compareDesigns, describeSchema } from "./sales";

// Tool results are data for the next model call. We return rows as data and never
// add instructions to them.
function ok<T extends Record<string, unknown>>(text: string, structured: T) {
  return { content: [{ type: "text" as const, text }], structuredContent: structured };
}

// A recoverable error: it says what went wrong AND what to try next.
function fail(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

const Limit = z.number().int().min(1).max(20).default(5).describe("How many rows to return (1-20). Only used by questions that rank rows.");
const Rows = z.array(z.record(z.string(), z.unknown()));

// Every tool reaches data ONLY through tenant.forTenant(who.orgId, ...). The company
// is the one from the verified token, never an argument. Exported so tests can build
// the server with a test database and identity.
export function createServer(tenant: TenantDb, who: Identity, today: () => string = () => new Date().toISOString().slice(0, 10)): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database design: its tables, columns, primary keys, foreign keys and constraints. Use when the user asks how the data is organised, what tables or columns exist, or before explaining a result. Does not return any sales data.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(z.object({
          name: z.string(),
          columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
          constraints: z.array(z.object({ type: z.string(), definition: z.string() })),
        })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const schema = await tenant.forTenant(who.orgId, (db) => describeSchema(db));
      const text = schema.tables.map((t) => `${t.name}(${t.columns.map((c) => c.name).join(", ")})`).join("\n");
      return ok(text, schema);
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer ONE named sales question for the user's company from the normalized database, such as monthly_revenue, top_products or best_customers. Pick the closest name from the list; you cannot write SQL. If no name fits, tell the user what you can answer instead. For a list of orders use list_orders; for totals by month, product or customer in a date range use get_sales_summary.",
      inputSchema: z.object({
        question: QuestionSchema.describe(
          "monthly_revenue | top_products | best_customers | revenue_by_category | revenue_by_city | average_order_value | orders_per_month | new_customers_per_month | slowest_products | repeat_customers",
        ),
        limit: Limit,
      }),
      outputSchema: z.object({ question: z.string(), title: z.string(), columns: z.string(), rows: Rows }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, limit }) => {
      const result = await tenant.forTenant(who.orgId, (db) => answerQuestion(db, who.orgId, question, limit));
      if (result.rows.length === 0) {
        return ok(`${result.title}: no data for your company yet. Ask an admin to load the sample data.`, result);
      }
      return ok(`${result.title} (${result.columns}):\n${result.rows.map((r) => Object.values(r).join(" | ")).join("\n")}`, result);
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized tables",
      description:
        "Run the same question against the old flat spreadsheet table and against the normalized tables, and report the differences and why the flat design gives wrong or split answers. Use when the user asks why normalization matters, or why the spreadsheet showed a customer in two cities.",
      inputSchema: z.object({
        question: CompareSchema.describe("revenue_by_city | best_customers | revenue_by_category"),
        limit: Limit,
      }),
      outputSchema: z.object({
        question: z.string(),
        why: z.string(),
        flat: z.object({ rows: Rows }),
        normalized: z.object({ rows: Rows }),
        anomalies: z.object({
          customersWithMoreThanOneCity: z.number(),
          rowsWithSeveralProductsInOneCell: z.number(),
          totalRevenueFlat: z.string().nullable(),
          totalRevenueNormalized: z.string().nullable(),
        }),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, limit }) => {
      const result = await tenant.forTenant(who.orgId, (db) => compareDesigns(db, who.orgId, question, limit));
      if (result.flat.rows.length === 0) {
        return fail("There is no spreadsheet data for your company yet. Ask an admin to run the seed script.");
      }
      const a = result.anomalies;
      return ok(
        `${result.why}\nFlat rows: ${result.flat.rows.length}, normalized rows: ${result.normalized.rows.length}. Customers with more than one city: ${a.customersWithMoreThanOneCity}. Rows with several products in one cell: ${a.rowsWithSeveralProductsInOneCell}. Total revenue: flat ${a.totalRevenueFlat}, normalized ${a.totalRevenueNormalized}.`,
        result,
      );
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the company's orders, newest first, one page at a time, optionally filtered by date range, customer name or product name. Use when the user wants to see, browse or find orders. Returns at most `limit` orders; pass `nextCursor` back as `cursor` for the next page. For totals use get_sales_summary instead.",
      inputSchema: ListOrdersInput,
      outputSchema: z.object({
        orders: z.array(z.object({
          order_number: z.string(), order_date: z.string(), customer: z.string(), items: z.number(), total: z.string(),
        })),
        nextCursor: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const result = await tenant.forTenant(who.orgId, (db) => listOrders(db, who.orgId, input));
      if ("error" in result) return fail("That cursor is not valid. Call list_orders again without a cursor to start from the newest order.");
      const text = result.orders.length
        ? result.orders.map((o) => `${o.order_number} | ${o.order_date} | ${o.customer} | ${o.items} items | ${o.total}`).join("\n") +
          (result.nextCursor ? `\nMore orders: call again with cursor "${result.nextCursor}".` : "")
        : "No orders match.";
      return ok(text, result);
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Totals (orders, units, revenue) grouped by month, product or customer, optionally within a date range. Use for questions like 'revenue by month in the second half' or 'which customers bought most between two dates'. Small, summarised output.",
      inputSchema: SummaryInput,
      outputSchema: z.object({ group_by: z.string(), groups: Rows }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const result = await tenant.forTenant(who.orgId, (db) => salesSummary(db, who.orgId, input));
      const text = result.groups.length
        ? result.groups.map((g) => `${g.group_name} | ${g.orders} orders | ${g.units} units | ${g.revenue}`).join("\n")
        : "No sales in that range.";
      return ok(text, result);
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a NEW order for an existing customer with one or more products. Use only when the user clearly asks to create or record an order. Customers and products must already exist (use their exact email and product names). Prices are taken from the catalog at the moment of sale. Creates a new order every time it is called, so do not call it twice for the same request.",
      inputSchema: CreateOrderInput,
      outputSchema: z.object({
        orderNumber: z.string(), orderDate: z.string(), total: z.string(),
        items: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: z.string() })),
      }),
      // Adds data, removes nothing, and two calls make two orders.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      let result;
      try {
        // One transaction: the order and ALL its items are saved together, or nothing is.
        result = await tenant.forTenant(who.orgId, (db) => createOrder(db, who.orgId, input, today()));
      } catch {
        // No database message here: it could contain row values. The code was logged.
        return fail("The order could not be saved, and nothing was recorded. Try again in a moment.");
      }
      if (!result.ok) return fail(result.message);
      const { ok: _ok, ...data } = result;
      return ok(`Created order ${data.orderNumber} for ${data.total} (${data.items.length} lines).`, data);
    },
  );

  return server;
}
