// Shared by migrate.mjs and seed.mjs: read the Neon connection string and connect.
import fs from "node:fs";
import pg from "pg";

// Every tenant database has an OWNER connection string, used for migrations only.
//   shared      -> NEON_OWNER_URL             (most companies, row-level security)
//   enterprise  -> NEON_ENTERPRISE_OWNER_URL  (one dedicated Neon database)
// Scripts act on the shared database unless you pass --db enterprise.
export const TARGETS = { shared: "NEON_OWNER_URL", enterprise: "NEON_ENTERPRISE_OWNER_URL" };

export function requestedTarget() {
  const i = process.argv.indexOf("--db");
  const name = i >= 0 ? process.argv[i + 1] : "shared";
  if (!TARGETS[name]) {
    console.error(`Unknown --db "${name}". Use shared or enterprise.`);
    process.exit(1);
  }
  return name;
}

export function readVar(name) {
  let value = process.env[name];
  if (!value && fs.existsSync(".dev.vars")) {
    const line = fs.readFileSync(".dev.vars", "utf8").split(String.fromCharCode(10)).map((l) => l.trim()).find((l) => l.startsWith(name + "="));
    value = line?.slice(name.length + 1).trim();
  }
  return value || undefined;
}

export function connectionString(target = requestedTarget()) {
  const url = readVar(TARGETS[target]);
  if (!url) {
    console.error(`${TARGETS[target]} (the OWNER role connection string of the ${target} database, for migrations only) is not set. Put it in .dev.vars or the environment (see .dev.vars.example).`);
    process.exit(1);
  }
  return url;
}

// Prints only the host, never the password, so a screenshot cannot leak it.
export function describeTarget(url) {
  const u = new URL(url);
  return `${u.hostname}${u.pathname}`;
}

export async function connect(target = requestedTarget()) {
  const url = connectionString(target);
  console.log(`Using the ${target} database: ${describeTarget(url)}`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}
