import { z } from "zod";
import type { Db } from "./db";

// Every query here is fixed text written and reviewed by a person. The model only
// picks a NAME from an enum and an optional small number. $1 is always the company.
// Step 6 adds row-level security so the database enforces this too.

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "orders_per_month",
  "new_customers_per_month",
  "slowest_products",
  "repeat_customers",
] as const;
export type QuestionName = (typeof QUESTION_NAMES)[number];

export const QuestionSchema = z.enum(QUESTION_NAMES);

interface Question {
  title: string;
  /** What the columns mean, shown to the model. */
  columns: string;
  sql: string;
  /** Whether $2 is a row limit. */
  limited: boolean;
}

const REVENUE = "sum(i.quantity * i.unit_price)";

export const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    title: "Revenue per month",
    columns: "month (YYYY-MM), revenue",
    limited: false,
    sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, ${REVENUE}::numeric(12,2) AS revenue
          FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    title: "Top products by revenue",
    columns: "product, units_sold, revenue",
    limited: true,
    sql: `SELECT p.name AS product, sum(i.quantity)::int AS units_sold, ${REVENUE}::numeric(12,2) AS revenue
          FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE i.org_id = $1 GROUP BY p.name ORDER BY revenue DESC, p.name LIMIT $2`,
  },
  best_customers: {
    title: "Best customers by revenue",
    columns: "customer, city, orders, revenue",
    limited: true,
    sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders, ${REVENUE}::numeric(12,2) AS revenue
          FROM customers c
          JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE c.org_id = $1 GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, c.name LIMIT $2`,
  },
  revenue_by_category: {
    title: "Revenue by product category",
    columns: "category, revenue",
    limited: false,
    sql: `SELECT cat.name AS category, ${REVENUE}::numeric(12,2) AS revenue
          FROM order_items i
          JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
          WHERE i.org_id = $1 GROUP BY cat.name ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    columns: "city, revenue",
    limited: false,
    sql: `SELECT c.city, ${REVENUE}::numeric(12,2) AS revenue
          FROM customers c
          JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE c.org_id = $1 GROUP BY c.city ORDER BY revenue DESC`,
  },
  average_order_value: {
    title: "Average order value per month",
    columns: "month, orders, average_order_value",
    limited: false,
    sql: `SELECT month, count(*)::int AS orders, avg(total)::numeric(12,2) AS average_order_value FROM (
            SELECT to_char(o.order_date, 'YYYY-MM') AS month, o.order_id, ${REVENUE} AS total
            FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
            WHERE o.org_id = $1 GROUP BY 1, o.order_id) t GROUP BY month ORDER BY month`,
  },
  orders_per_month: {
    title: "Number of orders per month",
    columns: "month, orders",
    limited: false,
    sql: `SELECT to_char(order_date, 'YYYY-MM') AS month, count(*)::int AS orders
          FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
  },
  new_customers_per_month: {
    title: "New customers per month (month of first order)",
    columns: "month, new_customers",
    limited: false,
    sql: `SELECT to_char(first_order, 'YYYY-MM') AS month, count(*)::int AS new_customers FROM (
            SELECT customer_id, min(order_date) AS first_order FROM orders WHERE org_id = $1 GROUP BY customer_id) t
          GROUP BY 1 ORDER BY 1`,
  },
  slowest_products: {
    title: "Slowest-selling products (fewest units)",
    columns: "product, units_sold",
    limited: true,
    sql: `SELECT p.name AS product, coalesce(sum(i.quantity), 0)::int AS units_sold
          FROM products p LEFT JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
          WHERE p.org_id = $1 GROUP BY p.name ORDER BY units_sold, p.name LIMIT $2`,
  },
  repeat_customers: {
    title: "Customers with more than one order",
    columns: "customer, orders, first_order, last_order",
    limited: true,
    sql: `SELECT c.name AS customer, count(*)::int AS orders, min(o.order_date)::text AS first_order, max(o.order_date)::text AS last_order
          FROM customers c JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
          WHERE c.org_id = $1 GROUP BY c.customer_id, c.name HAVING count(*) > 1 ORDER BY orders DESC, c.name LIMIT $2`,
  },
};

export async function answerQuestion(db: Db, orgId: string, name: QuestionName, limit: number) {
  const q = QUESTIONS[name];
  const rows = await db.query(q.sql, q.limited ? [orgId, limit] : [orgId]);
  return { question: name, title: q.title, columns: q.columns, rows };
}

// ---- compare_designs -------------------------------------------------------
// The same question asked of the flat spreadsheet table and of the 3NF tables.

export const COMPARE_NAMES = ["revenue_by_city", "best_customers", "revenue_by_category"] as const;
export const CompareSchema = z.enum(COMPARE_NAMES);
export type CompareName = (typeof COMPARE_NAMES)[number];

// Flat versions. They look reasonable and are quietly wrong, for the reasons in `why`.
// product_price is NULL on rows with several products in one cell, so those rows add nothing.
const FLAT_SQL: Record<CompareName, { sql: string; why: string }> = {
  revenue_by_city: {
    why: "A customer's city is repeated on every row. Lahore Traders changed city in August, so its revenue is split between two cities (an update anomaly).",
    sql: `SELECT customer_city AS city, sum(quantity * product_price)::numeric(12,2) AS revenue
          FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY revenue DESC NULLS LAST`,
  },
  best_customers: {
    why: "Customers are identified by repeated text. The same customer in two cities looks like two rows, and rows with several products in one cell have no price, so they add nothing.",
    sql: `SELECT customer_name AS customer, customer_city AS city, count(DISTINCT order_id)::int AS orders,
                 sum(quantity * product_price)::numeric(12,2) AS revenue
          FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1, 2 ORDER BY revenue DESC NULLS LAST, 1 LIMIT $2`,
  },
  revenue_by_category: {
    why: "Rows with several products in one cell carry only the first product's category and no price, so part of the revenue is missing or counted in the wrong category.",
    sql: `SELECT product_category AS category, sum(quantity * product_price)::numeric(12,2) AS revenue
          FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY revenue DESC NULLS LAST`,
  },
};

const NORMALIZED_FOR: Record<CompareName, QuestionName> = {
  revenue_by_city: "revenue_by_city",
  best_customers: "best_customers",
  revenue_by_category: "revenue_by_category",
};

export async function compareDesigns(db: Db, orgId: string, name: CompareName, limit: number) {
  const flat = FLAT_SQL[name];
  const flatRows = await db.query(flat.sql, name === "best_customers" ? [orgId, limit] : [orgId]);
  const normalized = await answerQuestion(db, orgId, NORMALIZED_FOR[name], limit);

  // Ready-made evidence of the anomalies, each a fixed query.
  const [multiCity] = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM (SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
       GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1) t`, [orgId]);
  const [multiCell] = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%;%'`, [orgId]);
  const [flatTotal] = await db.query<{ revenue: string | null }>(
    `SELECT sum(quantity * product_price)::numeric(12,2) AS revenue FROM staging.flat_sales WHERE org_id = $1`, [orgId]);
  const [realTotal] = await db.query<{ revenue: string | null }>(
    `SELECT sum(quantity * unit_price)::numeric(12,2) AS revenue FROM order_items WHERE org_id = $1`, [orgId]);

  return {
    question: name,
    why: flat.why,
    flat: { rows: flatRows },
    normalized: { rows: normalized.rows },
    anomalies: {
      customersWithMoreThanOneCity: multiCity?.n ?? 0,
      rowsWithSeveralProductsInOneCell: multiCell?.n ?? 0,
      totalRevenueFlat: flatTotal?.revenue ?? null,
      totalRevenueNormalized: realTotal?.revenue ?? null,
    },
  };
}

// ---- describe_schema -------------------------------------------------------
const SCHEMA_TABLES = ["categories", "customers", "products", "orders", "order_items"];

export async function describeSchema(db: Db) {
  const columns = await db.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
    `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1) ORDER BY table_name, ordinal_position`, [SCHEMA_TABLES]);
  const keys = await db.query<{ table_name: string; constraint_name: string; constraint_type: string; definition: string }>(
    `SELECT c.conrelid::regclass::text AS table_name, c.conname AS constraint_name,
            CASE c.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'f' THEN 'FOREIGN KEY' WHEN 'u' THEN 'UNIQUE' ELSE 'CHECK' END AS constraint_type,
            pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.conrelid::regclass::text = ANY($1) ORDER BY 1, 3, 2`, [SCHEMA_TABLES]);
  const tables = SCHEMA_TABLES.map((name) => ({
    name,
    columns: columns.filter((c) => c.table_name === name).map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })),
    constraints: keys.filter((k) => k.table_name === name).map((k) => ({ type: k.constraint_type, definition: k.definition })),
  }));
  return { tables };
}
