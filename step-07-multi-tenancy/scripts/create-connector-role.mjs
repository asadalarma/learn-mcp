// Creates the LOGIN role the Worker connects as (through Hyperdrive).
//   $env:CONNECTOR_PASSWORD = "a-long-random-password"; npm run create-connector-role
// It must be created with SQL (not in the Neon console): roles made in the console become
// members of neon_superuser, which has BYPASSRLS and would skip every policy.
import { connect, connectionString } from "./lib.mjs";

const password = process.env.CONNECTOR_PASSWORD;
if (!password || password.length < 16) {
  console.error("Set CONNECTOR_PASSWORD to a random password of at least 16 characters first.");
  process.exit(1);
}
const role = "stockroom_connector";
const client = await connect();
try {
  // format(%L) quotes the password safely on the server. Run AFTER migration 0006,
  // which creates the stockroom_app group role.
  const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount > 0;
  const verb = exists
    // Only the password: Neon's owner cannot change SUPERUSER or BYPASSRLS. The check below confirms both are off.
    ? "ALTER ROLE stockroom_connector WITH LOGIN PASSWORD %L"
    : "CREATE ROLE stockroom_connector LOGIN PASSWORD %L NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE IN ROLE stockroom_app";
  const { rows } = await client.query("SELECT format($1, $2::text) AS sql", [verb, password]);
  await client.query(rows[0].sql);
  if (exists) await client.query("GRANT stockroom_app TO stockroom_connector");

  const check = (await client.query(
    `SELECT rolbypassrls, rolsuper,
            EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
                    WHERE g.rolname = 'neon_superuser' AND u.rolname = $1) AS neon_super
     FROM pg_roles WHERE rolname = $1`, [role])).rows[0];
  console.log(`${exists ? "Updated" : "Created"} role ${role}: bypassrls=${check.rolbypassrls} superuser=${check.rolsuper}`);
  if (check.rolbypassrls || check.rolsuper || check.neon_super) {
    console.error("WARNING: this role can skip row-level security. Do not use it.");
    process.exitCode = 1;
  }
  const u = new URL(connectionString());
  console.log(`\nConnection string for Hyperdrive (use the DIRECT host, not -pooler; put your password in):`);
  console.log(`postgresql://${role}:<password>@${u.hostname.replace("-pooler", "")}${u.pathname}?sslmode=require`);
} finally {
  await client.end();
}
