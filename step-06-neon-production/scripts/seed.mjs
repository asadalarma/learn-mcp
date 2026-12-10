// Copies the demo company's sample data to YOUR company so you see it when you sign in.
//   npm run seed -- <your-org-id>
// Find your org id in the D1 table "organization" (npx wrangler d1 execute AUTH_DB --remote
// --command "SELECT id, name FROM organization").
import fs from "node:fs";
import { connect } from "./lib.mjs";

const orgId = process.argv[2];
if (!orgId || orgId === "demo") {
  console.error("Usage: npm run seed -- <your-org-id>   (not 'demo')");
  process.exit(1);
}
const statements = fs
  .readFileSync("db/seed/copy-demo-to-company.sql", "utf8")
  .split(/^-- split$/m)
  .map((s) => s.replace(/^--.*$/gm, "").trim())
  .filter(Boolean);

const client = await connect();
try {
  await client.query("BEGIN");
  for (const sql of statements) {
    const r = await client.query(sql, [orgId]);
    console.log(`${r.rowCount} rows: ${sql.split("\n")[0]}`);
  }
  await client.query("COMMIT");
} catch (err) {
  await client.query("ROLLBACK");
  console.error(`Seed failed and was rolled back: ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
