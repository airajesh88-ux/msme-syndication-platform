import pg from "pg";

/**
 * The seeded synthetic accounts have accepted the current platform terms, so each test starts where
 * it means to. People created during a test (the lender invitation) meet the terms page themselves.
 */
export default async function globalSetup() {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query(`update auth_user set terms_version = (select value->>'version' from config_versions where key = 'platform.terms' and status = 'approved' order by version desc limit 1), terms_accepted_at = now()`);
  await db.end();
}
