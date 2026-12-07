import { neon } from "@neondatabase/serverless";

// The one database interface the tools use: parameterized SQL in, rows out.
// Tools never build SQL text from model input. In tests the same interface is
// backed by PGlite (an in-process Postgres), so the SQL is tested for real.
export interface Db {
  query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

// Neon's HTTP driver: one fetch per query, which suits Workers (no open sockets
// kept between requests). Hyperdrive and transactions come in step 6.
export function neonDb(connectionString: string): Db {
  const sql = neon(connectionString);
  return {
    async query<T extends Record<string, unknown>>(text: string, params: unknown[] = []) {
      return (await sql.query(text, params)) as T[];
    },
  };
}
