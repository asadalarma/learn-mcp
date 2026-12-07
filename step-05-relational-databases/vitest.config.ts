import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Two projects: Worker tests run inside the Workers runtime; SQL tests run in plain
// Node against PGlite (a real Postgres engine in-process), so the migrations and every
// fixed query are tested without a Neon account.
export default defineConfig({
  test: {
    testTimeout: 30_000, // the first Worker request builds the auth instance
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              // The local workerd binary can lag behind today's date; tests pin the newest it supports.
              compatibilityDate: "2026-08-22",
              // Fake values: tests never call GitHub or Neon.
              bindings: {
                BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
                GITHUB_CLIENT_ID: "test",
                GITHUB_CLIENT_SECRET: "test",
                BASE_URL: "http://localhost:8787",
                NEON_DATABASE_URL: "postgresql://test:test@localhost.invalid/test",
              },
            },
          }),
        ],
        test: { name: "worker", include: ["test/*.test.ts"] },
      },
      { test: { name: "sql", include: ["test/db/**/*.test.ts"], environment: "node" } },
    ],
  },
});
