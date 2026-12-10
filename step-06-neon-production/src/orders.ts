import { z } from "zod";
import type { Db } from "./db";

// Fixed, reviewed SQL. The model supplies only validated values, always as parameters.
// $1 is always the company. Row-level security enforces the same boundary in the database.

// ---- list_orders -----------------------------------------------------------

export const ListOrdersInput = z.object({
  date_from: z.iso.date().optional().describe("Only orders on or after this date (YYYY-MM-DD)"),
  date_to: z.iso.date().optional().describe("Only orders on or before this date (YYYY-MM-DD)"),
  customer: z.string().trim().min(1).max(100).optional().describe("Part of a customer name, e.g. 'karachi'"),
  product: z.string().trim().min(1).max(100).optional().describe("Part of a product name; orders containing it"),
  limit: z.number().int().min(1).max(50).default(10).describe("Orders per page (1-50)"),
  cursor: z.string().max(40).optional().describe("The nextCursor from the previous page"),
});

// Escape LIKE wildcards so a customer called "100%" matches literally.
const like = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// The cursor is just "the last order id I saw", wrapped so clients treat it as opaque.
// It is not trusted: it is validated as an integer, and RLS still filters every row.
export const encodeCursor = (orderId: number) => btoa(`o:${orderId}`);
export function decodeCursor(cursor: string): number | null {
  try {
    const m = /^o:(\d{1,9})$/.exec(atob(cursor));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

export async function listOrders(db: Db, orgId: string, input: z.infer<typeof ListOrdersInput>) {
  let after: number | null = null;
  if (input.cursor !== undefined) {
    after = decodeCursor(input.cursor);
    if (after === null) return { error: "bad_cursor" as const };
  }
  const rows = await db.query<{
    order_id: number; order_number: string; order_date: string; customer: string; items: number; total: string;
  }>(
    `SELECT o.order_id, o.order_number, o.order_date::text AS order_date, c.name AS customer,
            t.items, t.total::numeric(12,2)::text AS total
     FROM orders o
     JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS items, coalesce(sum(i.quantity * i.unit_price), 0) AS total
       FROM order_items i WHERE i.org_id = o.org_id AND i.order_id = o.order_id) t
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2)
       AND ($3::date IS NULL OR o.order_date <= $3)
       AND ($4::text IS NULL OR c.name ILIKE '%' || $4 || '%')
       AND ($5::text IS NULL OR EXISTS (
             SELECT 1 FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
             WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND p.name ILIKE '%' || $5 || '%'))
       AND ($6::int IS NULL OR o.order_id < $6)
     ORDER BY o.order_id DESC
     LIMIT $7`,
    [orgId, input.date_from ?? null, input.date_to ?? null,
     input.customer ? like(input.customer) : null, input.product ? like(input.product) : null,
     after, input.limit + 1],
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    orders: page.map(({ order_id: _id, ...o }) => o), // the internal id stays inside
    nextCursor: rows.length > input.limit && last ? encodeCursor(last.order_id) : null,
  };
}

// ---- get_sales_summary -----------------------------------------------------

export const GROUPS = ["month", "product", "customer"] as const;
export const SummaryInput = z.object({
  group_by: z.enum(GROUPS).describe("month | product | customer"),
  date_from: z.iso.date().optional().describe("Only sales on or after this date (YYYY-MM-DD)"),
  date_to: z.iso.date().optional().describe("Only sales on or before this date (YYYY-MM-DD)"),
  limit: z.number().int().min(1).max(20).default(10).describe("Max groups for product and customer (1-20)"),
});

const SUMMARY_SQL: Record<(typeof GROUPS)[number], string> = {
  month: `SELECT to_char(o.order_date, 'YYYY-MM') AS group_name, count(DISTINCT o.order_id)::int AS orders,
                 sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS revenue
          FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2) AND ($3::date IS NULL OR o.order_date <= $3)
          GROUP BY 1 ORDER BY 1 LIMIT $4`,
  product: `SELECT p.name AS group_name, count(DISTINCT o.order_id)::int AS orders,
                   sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS revenue
            FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
            JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
            WHERE o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2) AND ($3::date IS NULL OR o.order_date <= $3)
            GROUP BY p.name ORDER BY sum(i.quantity * i.unit_price) DESC, p.name LIMIT $4`,
  customer: `SELECT c.name AS group_name, count(DISTINCT o.order_id)::int AS orders,
                    sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::numeric(12,2)::text AS revenue
             FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
             JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
             WHERE o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2) AND ($3::date IS NULL OR o.order_date <= $3)
             GROUP BY c.customer_id, c.name ORDER BY sum(i.quantity * i.unit_price) DESC, c.name LIMIT $4`,
};

export async function salesSummary(db: Db, orgId: string, input: z.infer<typeof SummaryInput>) {
  // Months are few (a year is 12), so show them all; rankings are capped by `limit`.
  const limit = input.group_by === "month" ? 60 : input.limit;
  const rows = await db.query(SUMMARY_SQL[input.group_by], [orgId, input.date_from ?? null, input.date_to ?? null, limit]);
  return { group_by: input.group_by, groups: rows };
}

// ---- create_order ----------------------------------------------------------

export const CreateOrderInput = z.object({
  customer_email: z.email().max(200).describe("Email of an existing customer, e.g. orders@karachifoods.example"),
  order_date: z.iso.date().optional().describe("Order date (YYYY-MM-DD). Defaults to today."),
  items: z
    .array(z.object({
      product_name: z.string().trim().min(1).max(100).describe("Exact product name, e.g. 'Pen box'"),
      quantity: z.number().int().min(1).max(1000),
    }))
    .min(1).max(20)
    .describe("1 to 20 different products"),
});

export type CreateOrderResult =
  | { ok: true; orderNumber: string; orderDate: string; total: string; items: { product: string; quantity: number; unitPrice: string }[] }
  | { ok: false; message: string };

export async function createOrder(db: Db, orgId: string, input: z.infer<typeof CreateOrderInput>, today: string): Promise<CreateOrderResult> {
  const names = input.items.map((i) => i.product_name.toLowerCase());
  if (new Set(names).size !== names.length) {
    return { ok: false, message: "The same product appears twice. Combine them into one line with the total quantity." };
  }
  const orderDate = input.order_date ?? today;
  if (orderDate > today) return { ok: false, message: `The order date ${orderDate} is in the future. Use ${today} or earlier.` };

  // Whether a customer or product is missing or belongs to another company, the answer
  // is the same: row-level security makes the other company's rows invisible.
  const [customer] = await db.query<{ customer_id: number }>(
    "SELECT customer_id FROM customers WHERE org_id = $1 AND lower(email) = lower($2)", [orgId, input.customer_email]);
  if (!customer) {
    return { ok: false, message: `No customer with the email ${input.customer_email}. Check the email with answer_business_question (best_customers) and try again.` };
  }

  const products = await db.query<{ product_id: number; name: string; list_price: string }>(
    "SELECT product_id, name, list_price::text AS list_price FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])",
    [orgId, names]);
  const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
  const missing = input.items.filter((i) => !byName.has(i.product_name.toLowerCase())).map((i) => i.product_name);
  if (missing.length) {
    return { ok: false, message: `No product named: ${missing.join(", ")}. Check the names with answer_business_question (top_products) and try again.` };
  }

  const orderNumber = `W-${orderDate.replaceAll("-", "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const [order] = await db.query<{ order_id: number }>(
    "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, $2, $3, $4) RETURNING order_id",
    [orgId, orderNumber, customer.customer_id, orderDate]);

  const lines: { product: string; quantity: number; unitPrice: string }[] = [];
  for (const item of input.items) {
    const product = byName.get(item.product_name.toLowerCase())!;
    // The sale price is COPIED from the catalog now, so a later price change cannot rewrite it.
    await db.query(
      "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
      [orgId, order!.order_id, product.product_id, item.quantity, product.list_price]);
    lines.push({ product: product.name, quantity: item.quantity, unitPrice: product.list_price });
  }
  const [{ total } = { total: "0.00" }] = await db.query<{ total: string }>(
    "SELECT coalesce(sum(quantity * unit_price), 0)::numeric(12,2)::text AS total FROM order_items WHERE org_id = $1 AND order_id = $2",
    [orgId, order!.order_id]);
  return { ok: true, orderNumber, orderDate, total, items: lines };
}
