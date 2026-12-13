// Applies db/migrations/*.sql, in order, each once, to EVERY tenant database:
// the shared one and (if NEON_ENTERPRISE_OWNER_URL is set) the dedicated enterprise one.
// Each database records what already ran in its own schema_migrations table, so a
// dedicated database can never drift from the shared one.
//   npm run migrate                 (every configured database)
//   npm run migrate -- --db shared  (just one)
import fs from "node:fs";
import path from "node:path";
import { TARGETS, connect, readVar } from "./lib.mjs";

const dir = "db/migrations";
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

const i = process.argv.indexOf("--db");
const targets = i >= 0 ? [process.argv[i + 1]] : Object.keys(TARGETS).filter((t) => t === "shared" || readVar(TARGETS[t]));
if (i < 0 && !readVar(TARGETS.enterprise)) console.log("(NEON_ENTERPRISE_OWNER_URL is not set, so only the shared database is migrated.)");

async function migrate(target) {
  const client = await connect(target);
  try {
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) {
        console.log(`skip    ${file} (already applied)`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(fs.readFileSync(path.join(dir, file), "utf8"));
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`applied ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`FAILED  ${file} on the ${target} database: ${err.message}`);
        return false;
      }
    }
    return true;
  } finally {
    await client.end();
  }
}

let allOk = true;
for (const t of targets) allOk = (await migrate(t)) && allOk;
if (!allOk) process.exitCode = 1;
