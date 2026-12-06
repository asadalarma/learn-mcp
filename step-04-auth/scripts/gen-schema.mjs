// Prints the SQL for Better Auth's tables so it can be saved as a D1 migration:
//   node scripts/gen-schema.mjs > migrations/0001_auth.sql
// It builds the same plugin list as src/auth.ts against a throwaway in-memory SQLite.
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";

const options = {
  baseURL: "http://localhost:8787",
  secret: "schema-only-not-a-real-secret-0123456789",
  database: new DatabaseSync(":memory:"),
  socialProviders: { github: { clientId: "x", clientSecret: "x" } },
  plugins: [
    organization(),
    jwt({ disableSettingJwtHeader: true }),
    mcp({ loginPage: "/sign-in", consentPage: "/consent", resource: "http://localhost:8787/mcp" }),
    cimd({ fetchClientMetadataResource: async () => new Response(), metadataProfile: "mcp-2026-07-28" }),
  ],
};
const { compileMigrations } = await getMigrations(options);
console.log(await compileMigrations());
