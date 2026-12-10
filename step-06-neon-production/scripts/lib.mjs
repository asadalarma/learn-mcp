// Shared by migrate.mjs and seed.mjs: read the Neon connection string and connect.
import fs from "node:fs";
import pg from "pg";

export function connectionString() {
  let url = process.env.NEON_OWNER_URL;
  if (!url && fs.existsSync(".dev.vars")) {
    const line = fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith("NEON_OWNER_URL="));
    url = line?.slice("NEON_OWNER_URL=".length).trim();
  }
  if (!url) {
    console.error("NEON_OWNER_URL (the OWNER role connection string, used for migrations only) is not set. Put it in .dev.vars or the environment (see .dev.vars.example).");
    process.exit(1);
  }
  return url;
}

// Prints only the host, never the password, so a screenshot cannot leak it.
export function describeTarget(url) {
  const u = new URL(url);
  return `${u.hostname}${u.pathname}`;
}

export async function connect() {
  const url = connectionString();
  console.log(`Using database: ${describeTarget(url)}`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}
