import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantDb } from "./db";
import { InviteRoles, type CompanyAdmin } from "./company";
import { SettingsSchema, SettingsUpdate, getSettings, updateSettings } from "./settings";
import { isAdmin, type TenantContext } from "./tenant";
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
export interface ServerDeps {
  /** The data layer for THIS company, chosen by the tenant router. Tools never see which database it is. */
  data: TenantDb;
  kv: KVNamespace;
  company: CompanyAdmin;
}

export function createServer(deps: ServerDeps, who: TenantContext, today: () => string = () => new Date().toISOString().slice(0, 10)): McpServer {
  const tenant = deps.data;
  const server = new McpServer({ name: "learn-mcp-step-07", version: "1.0.0" });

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

  // ---- company tools -----------------------------------------------------
  // None of these takes a company or user id. They act on the company the token speaks for.
  const forbidden = (what: string) => fail(`Forbidden (403): only company admins can ${what}. Ask an admin of your company.`);

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to, with their role in each, and say which one this connection is for. A connection speaks for ONE company. To work in another company, the user must disconnect and reconnect this connector and pick that company: no tool can switch it.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        current: z.string(),
        companies: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), current: z.boolean() })),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const mine = await deps.company.listMyCompanies(who.userId);
      const companies = mine.map((c) => ({ ...c, current: c.id === who.orgId }));
      const text = companies.map((c) => `${c.current ? "* " : "  "}${c.name} (${c.role})`).join("\n") +
        (companies.length > 1 ? "\nTo work in another company, disconnect and reconnect this connector and choose it." : "");
      return ok(text, { current: who.orgId, companies });
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description: "Show this company's settings: currency, fiscal year start month and the sales threshold. Any member may read them.",
      inputSchema: z.object({}),
      outputSchema: z.object({ settings: SettingsSchema, cached: z.boolean() }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const result = await getSettings(tenant, deps.kv, who);
      const s = result.settings;
      return ok(`Currency ${s.currency}, fiscal year starts in month ${s.fiscal_year_start_month}, sales threshold ${s.sales_threshold}.`, result);
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description: "Change this company's currency, fiscal year start month or sales threshold. Company admins only. Send only the settings to change.",
      inputSchema: SettingsUpdate,
      outputSchema: z.object({ settings: SettingsSchema }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (change) => {
      if (!isAdmin(who)) return forbidden("change settings");
      const settings = await updateSettings(tenant, deps.kv, who, change);
      return ok("Settings updated.", { settings });
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: "List the people in this company with their roles. Company admins only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdmin(who)) return forbidden("list members");
      const members = await deps.company.listMembers(who.orgId);
      return ok(members.map((m) => `${m.name} <${m.email}> (${m.role})`).join(", ") || "No members.", { members });
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite a person, by email, to join this company as a member or admin. They join the next time they sign in with that email. Company admins only. Creates a pending invitation; it does not send an email.",
      inputSchema: z.object({ email: z.email().max(200), role: InviteRoles.default("member") }),
      outputSchema: z.object({ invited: z.string(), role: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (!isAdmin(who)) return forbidden("invite people");
      if (role === "admin" && who.role !== "owner") return fail("Forbidden (403): only an owner can invite an admin.");
      const r = await deps.company.invite(who, email, role);
      if (!r.ok) return fail(r.message);
      return ok(`Invited ${email.toLowerCase()} as ${role}. They join when they next sign in.`, { invited: email.toLowerCase(), role });
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person, by email, from this company. They lose access on their very next request. Company admins only. This cannot be undone, so confirm the email with the user first. Owners cannot be removed, and only an owner can remove an admin.",
      inputSchema: z.object({ email: z.email().max(200) }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) => {
      if (!isAdmin(who)) return forbidden("remove people");
      const r = await deps.company.remove(who, email);
      if (!r.ok) return fail(r.message);
      return ok(`Removed ${email.toLowerCase()}. They lose access on their next call.`, { removed: email.toLowerCase() });
    },
  );

  return server;
}
