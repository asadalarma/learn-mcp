import { hyperdriveTenantDb, type TenantDb } from "./db";
import type { TenantContext } from "./tenant";

// THE tenant router: the one place that turns a tenant context into a database connection.
// Tools only ever see a TenantDb and never learn which database is behind it.

// The registry (a table the operator controls) names a binding, but the name is only a
// LOOKUP KEY into this fixed list. A row can never make the Worker read an arbitrary binding.
export const DEDICATED_BINDINGS = ["HYPERDRIVE_ENTERPRISE"] as const;
type DedicatedBinding = (typeof DEDICATED_BINDINGS)[number];

export interface RouterConfig {
  shared: TenantDb;
  /** Dedicated databases by binding name. */
  dedicated: Partial<Record<DedicatedBinding, TenantDb>>;
}

export function createRouter(config: RouterConfig) {
  return {
    /** The data layer for one request's company. */
    dataFor(ctx: Pick<TenantContext, "tier" | "dbBinding" | "orgId">): TenantDb {
      if (ctx.tier === "shared") return config.shared;
      const name = DEDICATED_BINDINGS.find((b) => b === ctx.dbBinding);
      const db = name ? config.dedicated[name] : undefined;
      // Fail CLOSED: an enterprise company never silently falls back to the shared database.
      if (!db) throw new Error("This company's dedicated database is not available.");
      return db;
    },
    /** The shared database, used to read the tenant registry. */
    shared: config.shared,
  };
}
export type TenantRouter = ReturnType<typeof createRouter>;

export function routerFromEnv(env: Cloudflare.Env, waitUntil: (p: Promise<unknown>) => void): TenantRouter {
  const e = env as Cloudflare.Env & { HYPERDRIVE_ENTERPRISE?: Hyperdrive };
  return createRouter({
    shared: hyperdriveTenantDb(env.HYPERDRIVE.connectionString, waitUntil),
    dedicated: e.HYPERDRIVE_ENTERPRISE
      ? { HYPERDRIVE_ENTERPRISE: hyperdriveTenantDb(e.HYPERDRIVE_ENTERPRISE.connectionString, waitUntil) }
      : {},
  });
}
