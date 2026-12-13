// Records which tier a company is on, in the SHARED database's tenants table.
//   npm run register-tenant -- <org-id> shared
//   npm run register-tenant -- <org-id> enterprise HYPERDRIVE_ENTERPRISE
// A company with no row is treated as shared. Run as the owner role: the Worker's
// connector role can only read this table, so no tool can promote or demote a company.
import { connect } from "./lib.mjs";

const [orgId, tier, binding] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!orgId || !["shared", "enterprise"].includes(tier) || (tier === "enterprise") !== Boolean(binding)) {
  console.error("Usage: npm run register-tenant -- <org-id> shared");
  console.error("       npm run register-tenant -- <org-id> enterprise HYPERDRIVE_ENTERPRISE");
  process.exit(1);
}
const client = await connect("shared");
try {
  await client.query(
    `INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, db_binding = EXCLUDED.db_binding`,
    [orgId, tier, binding ?? null],
  );
  console.log(`Registered ${orgId} as ${tier}${binding ? ` (${binding})` : ""}.`);
} finally {
  await client.end();
}
