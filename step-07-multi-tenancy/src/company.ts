import { z } from "zod";
import type { TenantContext } from "./tenant";

// Company operations on the AUTH database (D1): who belongs to which company, invitations,
// removals. Every function takes the company from the verified tenant context, never from
// tool input. A tool can only ever act on the company its token speaks for.

export const InviteRoles = z.enum(["member", "admin"]); // an owner is never created by invitation

export interface CompanyAdmin {
  listMyCompanies(userId: string): Promise<{ id: string; name: string; role: string }[]>;
  listMembers(orgId: string): Promise<{ name: string; email: string; role: string }[]>;
  invite(ctx: TenantContext, email: string, role: z.infer<typeof InviteRoles>): Promise<{ ok: true } | { ok: false; message: string }>;
  remove(ctx: TenantContext, email: string): Promise<{ ok: true } | { ok: false; message: string }>;
}

export function d1CompanyAdmin(db: D1Database): CompanyAdmin {
  return {
    async listMyCompanies(userId) {
      const { results } = await db
        .prepare("SELECT o.id AS id, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?1 ORDER BY o.name LIMIT 50")
        .bind(userId).all<{ id: string; name: string; role: string }>();
      return results;
    },

    async listMembers(orgId) {
      const { results } = await db
        .prepare("SELECT u.name AS name, u.email AS email, m.role AS role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?1 ORDER BY u.name LIMIT 200")
        .bind(orgId).all<{ name: string; email: string; role: string }>();
      return results;
    },

    async invite(ctx, email, role) {
      const e = email.toLowerCase();
      const existing = await db
        .prepare("SELECT 1 AS x FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?1 AND lower(u.email) = ?2")
        .bind(ctx.orgId, e).first();
      if (existing) return { ok: false, message: `${e} is already a member of this company.` };
      const pending = await db
        .prepare("SELECT 1 AS x FROM invitation WHERE organizationId = ?1 AND lower(email) = ?2 AND status = 'pending' AND expiresAt > ?3")
        .bind(ctx.orgId, e, new Date().toISOString()).first();
      if (pending) return { ok: false, message: `${e} already has a pending invitation.` };
      const now = new Date();
      await db
        .prepare("INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6, ?7)")
        .bind(crypto.randomUUID(), ctx.orgId, e, role, new Date(now.getTime() + 7 * 864e5).toISOString(), now.toISOString(), ctx.userId)
        .run();
      return { ok: true };
    },

    async remove(ctx, email) {
      const e = email.toLowerCase();
      const target = await db
        .prepare("SELECT m.id AS id, m.userId AS userId, m.role AS role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?1 AND lower(u.email) = ?2")
        .bind(ctx.orgId, e).first<{ id: string; userId: string; role: string }>();
      // The same answer whether the person never existed or belongs to another company.
      if (!target) return { ok: false, message: `${e} is not a member of this company.` };
      if (target.userId === ctx.userId) return { ok: false, message: "You cannot remove yourself. Ask another admin." };
      if (target.role === "owner") return { ok: false, message: "An owner cannot be removed here." };
      if (target.role === "admin" && ctx.role !== "owner") return { ok: false, message: "Only an owner can remove an admin." };
      // The org id is in the WHERE clause too: the delete can only touch THIS company.
      await db.prepare("DELETE FROM member WHERE id = ?1 AND organizationId = ?2").bind(target.id, ctx.orgId).run();
      return { ok: true };
    },
  };
}

// Called when someone signs in: turn any pending, unexpired invitation for their email
// into a membership. Returns how many were accepted.
export async function acceptInvitations(db: D1Database, userId: string): Promise<number> {
  const user = await db.prepare("SELECT lower(email) AS email FROM user WHERE id = ?1").bind(userId).first<{ email: string }>();
  if (!user) return 0;
  const { results } = await db
    .prepare("SELECT id, organizationId, role FROM invitation WHERE lower(email) = ?1 AND status = 'pending' AND expiresAt > ?2")
    .bind(user.email, new Date().toISOString()).all<{ id: string; organizationId: string; role: string | null }>();
  for (const inv of results) {
    const role = inv.role === "admin" ? "admin" : "member"; // never anything higher than an invitation can grant
    await db.batch([
      db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM member WHERE organizationId = ?2 AND userId = ?3)")
        .bind(crypto.randomUUID(), inv.organizationId, userId, role, new Date().toISOString()),
      db.prepare("UPDATE invitation SET status = 'accepted' WHERE id = ?1").bind(inv.id),
    ]);
  }
  return results.length;
}
