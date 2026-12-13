import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env, waitUntil } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, type Auth } from "./auth";
import { d1CompanyAdmin } from "./company";
import { routerFromEnv } from "./router";
import { resolveTenant, type TenantContext } from "./tenant";
import { consentPage, signInPage, selectOrganizationPage, html } from "./pages";
import { createServer } from "./tools";

// The MCP handler is created ONCE. The factory runs per request and receives the
// identity we resolved (and verified against the database) for that request.
const handler = createMcpHandler((ctx) => {
  const who = ctx.authInfo?.extra?.tenant as TenantContext | undefined;
  if (!who) throw new Error("No verified tenant on this request.");
  // The router picks this company's database (shared or dedicated). Tools never see which.
  const router = routerFromEnv(env, (p) => waitUntil(p));
  return createServer({ data: router.dataFor(who), kv: env.SETTINGS, company: d1CompanyAdmin(env.AUTH_DB) }, who);
});

// Auth holds configuration only (no request data), so one lazy instance is fine.
let authInstance: Auth | undefined;
const getAuth = (): Auth => (authInstance ??= createAuth(env));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request, _env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const auth = getAuth();
    const p = url.pathname;

    // Better Auth's own endpoints (sign-in, OAuth authorize/token, JWKS, ...).
    if (p.startsWith("/api/auth/")) return auth.handler(request);

    // OAuth discovery documents that live at the root of the domain.
    if (p.startsWith("/.well-known/")) {
      const res = await auth.handler(request);
      if (res.status !== 404) return res;
      return json(404, { error: "not_found" });
    }

    // Our three small pages for the OAuth sign-in flow.
    if (p === "/sign-in") return html(signInPage());
    if (p === "/select-organization") return html(selectOrganizationPage());
    if (p === "/consent") return consentPage(auth, request);

    if (p === "/mcp") {
      // 401 (with discovery info) when there is no valid token for THIS server.
      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          // Company comes from the verified token; role comes from the database.
          const router = routerFromEnv(env, (p) => waitUntil(p));
          const resolved = await resolveTenant(claims as Record<string, unknown>, {
            membership: async (orgId, userId) =>
              env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).first<{ role: string }>(),
            registry: async (orgId) => {
              const rows = await router.shared.forTenant(orgId, (q) => q.query("SELECT tier, db_binding FROM tenants WHERE org_id = $1", [orgId]));
              const r = rows[0] as { tier: "shared" | "enterprise"; db_binding: string | null } | undefined;
              return r ? { tier: r.tier, dbBinding: r.db_binding } : null;
            },
          });
          if (!resolved.ok) return json(resolved.status, { error: resolved.message });
          return handler.fetch(req, {
            authInfo: {
              token: "verified",
              clientId: String(claims.azp ?? "unknown"),
              scopes: String(claims.scope ?? "").split(" "),
              extra: { tenant: resolved.ctx },
            },
          });
        },
        { resource: `${env.BASE_URL}/mcp`, requiredScopes: ["mcp:tools"] },
      );
      return protectedHandler(request);
    }

    void ctx;
    return new Response("Stockroom sales MCP server. Connect a client to /mcp.", { status: 200 });
  },
} satisfies ExportedHandler<Env>;
