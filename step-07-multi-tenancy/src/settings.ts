import { z } from "zod";
import type { Db, TenantDb } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

// Per-company settings. The source of truth is the company's own database (shared or
// dedicated), protected by row-level security. Workers KV only caches them, for a minute,
// under a key that starts with the company, and the cache is cleared on every update.

export const SettingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code such as USD"),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0).max(1_000_000_000),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const SettingsUpdate = SettingsSchema.partial().refine((v) => Object.keys(v).length > 0, "Change at least one setting");

const DEFAULTS: Settings = { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1000 };
const CACHE_SECONDS = 60; // KV cannot expire a key sooner than this

export async function getSettings(data: TenantDb, kv: KVNamespace, ctx: TenantContext): Promise<{ settings: Settings; cached: boolean }> {
  const key = tenantKey(ctx, "settings");
  const hit = await kv.get(key, "json");
  const parsed = SettingsSchema.safeParse(hit);
  if (parsed.success) return { settings: parsed.data, cached: true };

  const settings = await data.forTenant(ctx.orgId, async (db: Db) => {
    const [row] = await db.query<{ currency: string; fiscal_year_start_month: number; sales_threshold: string }>(
      "SELECT currency, fiscal_year_start_month, sales_threshold::text FROM company_settings WHERE org_id = $1", [ctx.orgId]);
    return row ? { currency: row.currency, fiscal_year_start_month: row.fiscal_year_start_month, sales_threshold: Number(row.sales_threshold) } : DEFAULTS;
  });
  await kv.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return { settings, cached: false };
}

export async function updateSettings(data: TenantDb, kv: KVNamespace, ctx: TenantContext, change: z.infer<typeof SettingsUpdate>): Promise<Settings> {
  const next = await data.forTenant(ctx.orgId, async (db: Db) => {
    const [row] = await db.query<{ currency: string; fiscal_year_start_month: number; sales_threshold: string }>(
      "SELECT currency, fiscal_year_start_month, sales_threshold::text FROM company_settings WHERE org_id = $1", [ctx.orgId]);
    const current: Settings = row ? { currency: row.currency, fiscal_year_start_month: row.fiscal_year_start_month, sales_threshold: Number(row.sales_threshold) } : DEFAULTS;
    const merged = { ...current, ...change };
    await db.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency,
         fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
         sales_threshold = EXCLUDED.sales_threshold, updated_at = now()`,
      [ctx.orgId, merged.currency, merged.fiscal_year_start_month, merged.sales_threshold]);
    return merged;
  });
  // Clear AFTER the commit, so a reader that refills the cache sees the new values.
  await kv.delete(tenantKey(ctx, "settings"));
  return next;
}
