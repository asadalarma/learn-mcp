import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The local workerd binary can lag behind today's date, which would stop
      // the test runtime from starting. Tests pin the newest date it supports.
      miniflare: { compatibilityDate: "2026-08-22" },
    }),
  ],
});
