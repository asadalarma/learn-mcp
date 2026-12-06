import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // The local workerd binary can lag behind today's date; tests pin the newest it supports.
        compatibilityDate: "2026-08-22",
        // Fake values: tests never call GitHub.
        bindings: {
          BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
          GITHUB_CLIENT_ID: "test",
          GITHUB_CLIENT_SECRET: "test",
          BASE_URL: "http://localhost:8787",
        },
      },
    }),
  ],
});
