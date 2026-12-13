// THE tenant module. One tenant context per request, resolved here and nowhere else, and the
// helpers every later step uses to name things (KV keys, Durable Objects) and to carry the
// company through background work (queue messages, Workflow runs, tasks, events).

export type Role = "member" | "admin" | "owner";
export type Tier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: Role;
  tier: Tier;
  /** Which dedicated database the company uses. Null on the shared tier. */
  dbBinding: string | null;
  requestId: string;
}

export const isAdmin = (c: Pick<TenantContext, "role">): boolean => c.role === "admin" || c.role === "owner";

// Claim our auth server adds to access tokens (see auth.ts customAccessTokenClaims).
export const ORG_CLAIM = "https://stockroom.example/org_id";

export type TenantResult =
  | { ok: true; ctx: TenantContext }
  | { ok: false; status: 401 | 403; message: string };

// What the tenant module needs from the outside world, so it can be tested without either.
export interface TenantLookups {
  /** The user's CURRENT role in the company, or null if they are not a member (auth database). */
  membership(orgId: string, userId: string): Promise<{ role: string } | null>;
  /** The company's tier from the tenant registry (shared database). */
  registry(orgId: string): Promise<{ tier: Tier; dbBinding: string | null } | null>;
}

// 1) The user and company come ONLY from the verified token claims.
// 2) Membership and role are re-checked on EVERY request, so removal or demotion applies
//    to the very next call, even though the token itself is still valid.
export async function resolveTenant(
  claims: Record<string, unknown>,
  lookups: TenantLookups,
  requestId: string = crypto.randomUUID(),
): Promise<TenantResult> {
  const userId = typeof claims.sub === "string" && claims.sub ? claims.sub : null;
  const orgId = typeof claims[ORG_CLAIM] === "string" && claims[ORG_CLAIM] ? (claims[ORG_CLAIM] as string) : null;
  if (!userId) return { ok: false, status: 401, message: "Token has no subject." };
  if (!orgId) return { ok: false, status: 403, message: "Token has no company. Reconnect the connector and pick a company." };

  const member = await lookups.membership(orgId, userId);
  if (!member) return { ok: false, status: 403, message: "You are not a member of this company." };
  const role: Role = member.role === "owner" || member.role === "admin" ? member.role : "member";

  const entry = await lookups.registry(orgId);
  const tier: Tier = entry?.tier ?? "shared";
  return { ok: true, ctx: { orgId, userId, role, tier, dbBinding: tier === "enterprise" ? (entry?.dbBinding ?? null) : null, requestId } };
}

// ---- tenant-scoped names ------------------------------------------------------

// A part may not contain ":" (the separator) or control characters, so no part can be
// crafted to look like another company's key.
function part(p: string): string {
  if (!p || /[:\s\u0000-\u001f]/.test(p)) throw new Error("Invalid key part");
  return p;
}

/** KV key: org:<orgId>:<parts...>. Every KV key in this project is built here. */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part");
  return ["org", part(ctx.orgId), ...parts.map(part)].join(":");
}

/** Durable Object name for per-user state: org:<orgId>:user:<userId>. */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${part(ctx.orgId)}:user:${part(ctx.userId)}`;
}

/** Durable Object name for company-wide state: org:<orgId>. */
export function tenantCompanyObjectName(ctx: Pick<TenantContext, "orgId">): string {
  return `org:${part(ctx.orgId)}`;
}

// What every queue message, Workflow run, task and event carries (steps 12 to 16). The
// handler re-checks it with resolveTenant-style lookups before touching data.
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export const envelopeOf = (ctx: TenantContext): TenantEnvelope => ({ orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId });

export function parseEnvelope(value: unknown): TenantEnvelope {
  const v = value as Partial<TenantEnvelope> | null;
  if (!v || typeof v.orgId !== "string" || typeof v.userId !== "string" || typeof v.requestId !== "string" || !v.orgId || !v.userId) {
    throw new Error("Message has no valid tenant envelope");
  }
  return { orgId: v.orgId, userId: v.userId, requestId: v.requestId };
}
