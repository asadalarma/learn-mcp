// Secrets and plain variables that `wrangler types` cannot see from wrangler.jsonc.
// Set secrets with `npx wrangler secret put NAME`; locally put them in .dev.vars.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** Neon connection string (a Wrangler secret, never committed). */
    NEON_DATABASE_URL: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    /** Public origin of this Worker, no trailing slash. Also the token issuer. */
    BASE_URL: string;
  }
}
