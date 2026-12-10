import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env, waitUntil } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, type Auth } from "./auth";
import { hyperdriveTenantDb } from "./db";
import { resolveIdentity, type Identity } from "./identity";
import { consentPage, signInPage, selectOrganizationPage, html } from "./pages";
import { createServer } from "./tools";

// The MCP handler is created ONCE. The factory runs per request and receives the
// identity we resolved (and verified against the database) for that request.
const handler = createMcpHandler((ctx) => {
  const who = ctx.authInfo?.extra?.identity as Identity | undefined;
  if (!who) throw new Error("No verified identity on this request.");
  // The Worker never holds a database password of its own: Hyperdrive supplies the
  // connection string for the least-privilege login role.
  const tenantDb = hyperdriveTenantDb(env.HYPERDRIVE.connectionString, (p) => waitUntil(p));
  return createServer(tenantDb, who);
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
          const resolved = await resolveIdentity(env.AUTH_DB, claims as Record<string, unknown>);
          if (!resolved.ok) return json(resolved.status, { error: resolved.message });
          return handler.fetch(req, {
            authInfo: {
              token: "verified",
              clientId: String(claims.azp ?? "unknown"),
              scopes: String(claims.scope ?? "").split(" "),
              extra: { identity: resolved.identity },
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
