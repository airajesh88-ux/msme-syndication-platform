/**
 * Compares a restored database with its source: row counts on every table, and the audit hash chain
 * verified on the restored copy. Usage: SOURCE_URL=... TARGET_URL=... tsx scripts/restore-verify.ts
 */
import pg from "pg";

async function counts(url: string) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const tables = (await c.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename as string);
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = Number((await c.query(`select count(*) from "${t}"`)).rows[0].count);
  await c.end();
  return out;
}

const source = process.env.SOURCE_URL;
const target = process.env.TARGET_URL;
if (!source || !target) throw new Error("Set SOURCE_URL and TARGET_URL");
const [a, b] = await Promise.all([counts(source), counts(target)]);
const diffs = Object.keys({ ...a, ...b }).filter((t) => a[t] !== b[t]).map((t) => ({ table: t, source: a[t] ?? null, restored: b[t] ?? null }));
process.env.DATABASE_URL = target;
const { getDb, closeDb } = await import("@msme/db");
const { verifyAuditChain } = await import("@msme/audit");
const breaks = await getDb().transaction((tx) => verifyAuditChain(tx));
await closeDb();
const ok = diffs.length === 0 && breaks.length === 0;
console.log(JSON.stringify({ level: ok ? "info" : "error", msg: ok ? "restore verified" : "restore does not match", tables: Object.keys(b).length, rows: Object.values(b).reduce((x, y) => x + y, 0), auditEvents: b.audit_events ?? null, diffs, chainBreaks: breaks.length }));
if (!ok) process.exitCode = 1;
