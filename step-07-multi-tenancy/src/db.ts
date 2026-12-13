import { Client } from "pg";

// The database interface the tools use: parameterized SQL in, rows out.
// Tools never build SQL text from model input.
export interface Db {
  query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

// THE ONLY WAY a tool touches business data. It opens a transaction, sets the company
// for that transaction only, runs the tool's queries and commits. Because the company
// is set with set_config(..., true) (transaction-local), a pooled connection can never
// carry one company's setting into the next request (book lesson 19.9).
export interface TenantDb {
  forTenant<T>(orgId: string, fn: (db: Db) => Promise<T>): Promise<T>;
}

// Postgres over Hyperdrive, as the least-privilege login role. Hyperdrive pools the
// connections and keeps them warm near the database; we open one short-lived client
// per tool call, which is how Workers are meant to use it.
export function hyperdriveTenantDb(connectionString: string, waitUntil: (p: Promise<unknown>) => void): TenantDb {
  return {
    async forTenant<T>(orgId: string, fn: (db: Db) => Promise<T>): Promise<T> {
      const client = new Client({ connectionString });
      await client.connect();
      try {
        await client.query("BEGIN");
        // The company is a PARAMETER, never pasted into SQL text.
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        const result = await fn({
          async query(text, params = []) {
            return (await client.query(text, params)).rows as never;
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        // Log only the error code. Messages can contain row values (for example the
        // key of a duplicate), and rows must never reach logs (book lesson 19.10).
        console.error("db error", (err as { code?: string }).code ?? "unknown");
        throw err;
      } finally {
        waitUntil(client.end().catch(() => undefined));
      }
    },
  };
}
