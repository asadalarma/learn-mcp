// Who is calling, which company they chose, and what role they have right now.
// Resolved ONCE per request here. Tools never take a company or user id as input.

export type Role = "member" | "admin" | "owner";

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
}

// Claim our auth server adds to access tokens (see auth.ts customAccessTokenClaims).
export const ORG_CLAIM = "https://stockroom.example/org_id";

export type IdentityResult =
  | { ok: true; identity: Identity }
  | { ok: false; status: 401 | 403; message: string };

export async function resolveIdentity(
  db: D1Database,
  claims: Record<string, unknown>,
): Promise<IdentityResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : null;
  if (!userId) return { ok: false, status: 401, message: "Token has no subject." };
  if (!orgId) return { ok: false, status: 403, message: "Token has no company. Reconnect the connector and pick a company." };

  // The role is read from the database on EVERY request, never from the token,
  // so removing or demoting someone takes effect on their next call.
  const row = await db
    .prepare("SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2")
    .bind(orgId, userId)
    .first<{ role: string }>();
  if (!row) return { ok: false, status: 403, message: "You are no longer a member of this company." };

  const role: Role = row.role === "owner" || row.role === "admin" ? row.role : "member";
  return { ok: true, identity: { userId, orgId, role } };
}

export const isAdmin = (i: Identity): boolean => i.role === "admin" || i.role === "owner";

export async function listMembers(db: D1Database, orgId: string) {
  const { results } = await db
    .prepare(
      "SELECT u.name AS name, u.email AS email, m.role AS role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?1 ORDER BY u.name LIMIT 200",
    )
    .bind(orgId)
    .all<{ name: string; email: string; role: string }>();
  return results;
}
