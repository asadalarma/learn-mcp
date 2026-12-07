import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Db } from "./db";
import type { Identity } from "./identity";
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

// Exported so tests can build the server with a test database and identity.
export function createServer(db: Db, who: Identity): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });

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
      const schema = await describeSchema(db);
      const text = schema.tables.map((t) => `${t.name}(${t.columns.map((c) => c.name).join(", ")})`).join("\n");
      return ok(text, schema);
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer ONE named sales question for the user's company from the normalized database, such as monthly_revenue, top_products or best_customers. Pick the closest name from the list; you cannot write SQL. If no name fits, tell the user what you can answer instead.",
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
      const result = await answerQuestion(db, who.orgId, question, limit);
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
      const result = await compareDesigns(db, who.orgId, question, limit);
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

  return server;
}

