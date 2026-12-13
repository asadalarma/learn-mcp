import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./guarded-fetch";
import { acceptInvitations } from "./company";
import { ORG_CLAIM } from "./tenant";

// One Better Auth instance, built lazily from the Worker's bindings. It holds
// configuration only. Nothing about a request is kept on it.
export function createAuth(env: Cloudflare.Env) {
  // Fail with a clear message instead of a vague 1101 when a secret was never set.
  for (const name of ["BASE_URL", "BETTER_AUTH_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"] as const) {
    if (!env[name]) throw new Error(`Missing setting ${name}. Set it with: npx wrangler secret put ${name}`);
  }
  const resource = `${env.BASE_URL}/mcp`;

  return betterAuth({
    baseURL: env.BASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth talks to D1 directly through its built-in D1 dialect.
    database: env.AUTH_DB,
    socialProviders: {
      github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
    },
    // The JWT plugin's own /token route would hand out session JWTs signed with
    // the same key as access tokens, so switch it off (Better Auth MCP guide).
    disabledPaths: ["/token"],
    // Workers do not set X-Forwarded-For; rate limiting needs the real address.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      user: {
        create: {
          // First sign-in: give the person a personal company they own.
          // Plain SQL (not auth.api) so this hook cannot loop back into the instance.
          after: async (user) => {
            const orgId = crypto.randomUUID();
            const now = new Date().toISOString();
            await env.AUTH_DB.batch([
              env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?2, ?3, ?4)")
                .bind(orgId, `${user.name || "My"} workspace`, `personal-${user.id.toLowerCase()}`, now),
              env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'owner', ?4)")
                .bind(crypto.randomUUID(), orgId, user.id, now),
            ]);
          },
        },
      },
      session: {
        create: {
          // Start every session in one of the person's companies.
          before: async (session) => {
            // A person invited to a company joins it the moment they sign in.
            await acceptInvitations(env.AUTH_DB, session.userId);
            const row = await env.AUTH_DB.prepare(
              "SELECT organizationId FROM member WHERE userId = ?1 ORDER BY createdAt LIMIT 1",
            )
              .bind(session.userId)
              .first<{ organizationId: string }>();
            return { data: { ...session, activeOrganizationId: row?.organizationId ?? null } };
          },
        },
      },
    },
    plugins: [
      organization({ roles: undefined }), // default roles: owner, admin, member
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource,
        scopes: ["openid", "profile", "email", "offline_access", "mcp:tools"],
        // Pick the company AFTER sign-in and BEFORE consent. The choice is
        // stored as the consent reference and ends up in the token.
        postLogin: {
          page: "/select-organization",
          shouldRedirect: async ({ session, isContinuation }): Promise<boolean> => {
            const { results } = await env.AUTH_DB.prepare("SELECT organizationId FROM member WHERE userId = ?1")
              .bind(session.userId)
              .all<{ organizationId: string }>();
            if (results.length === 0) return false;
            const activeIsValid = results.some((r) => r.organizationId === session.activeOrganizationId);
            if (isContinuation) return !activeIsValid;
            return results.length > 1 || !activeIsValid;
          },
          consentReferenceId: ({ session }) => (session.activeOrganizationId as string | undefined) ?? undefined,
        },
        customAccessTokenClaims: ({ referenceId }) => {
          // No company chosen means no token: refuse rather than guess.
          if (!referenceId) throw new Error("A company must be chosen before connecting.");
          return { [ORG_CLAIM]: referenceId };
        },
        // Rotated refresh tokens may not be replayed at all.
        refreshTokenReuseInterval: 0,
        // FALLBACK: Dynamic Client Registration, for clients (ChatGPT today) that
        // cannot use Client ID Metadata Documents. The spec deprecates it, and
        // unauthenticated registration lets anyone on the internet create a client,
        // so anonymous clients get only the one scope this server needs.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access", "mcp:tools"],
        clientRegistrationAllowedScopes: ["openid", "profile", "email", "offline_access", "mcp:tools"],
      }),
      // Client ID Metadata Documents: the preferred way for Claude and ChatGPT
      // to identify themselves (no Dynamic Client Registration). Every fetch
      // goes through our guarded transport.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
