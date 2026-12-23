import pg from "pg";

/** Fresh schema, migrations, reference data and synthetic seed for the integration tests. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5432/msme_test";
  process.env.DATABASE_URL = url;
  process.env.BETTER_AUTH_SECRET ??= "test-secret-0123456789-0123456789-abcdef";
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await c.end();
  const { runMigrations } = await import("@msme/db/migrate");
  await runMigrations();
  const { seedReference, seedSynthetic } = await import("../scripts/seed");
  await seedReference();
  await seedSynthetic("Synthetic-Pass-2026!");
  const { closeDb } = await import("@msme/db");
  await closeDb();
}
