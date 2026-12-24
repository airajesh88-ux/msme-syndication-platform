/**
 * Keeps preview (staging) builds away from the production database.
 *
 * The Neon integration gives each preview deployment its own database branch, copied from
 * production. Every production build records which database host it migrated ("production
 * marker"). A preview build then compares its own host with the marker it finds:
 *   - same host as production: this is the production database, so the preview build touches nothing;
 *   - production marker but another host: a fresh branch copy, so it is wiped and rebuilt from
 *     migrations and synthetic seed data (production rows never carry over into staging);
 *   - preview marker with its own host: the staging branch prepared earlier, migrated in place;
 *   - no marker at all: unknown database, so nothing is touched.
 *
 * Usage: tsx src/env-marker.ts record-production | prepare-preview
 * prepare-preview prints "ready" (exit 0) when the preview build may migrate and seed, or the
 * reason it may not (exit 3).
 */
import pg from "pg";

export type MarkerDecision =
  | { action: "refuse"; reason: string }
  | { action: "reset"; reason: string }
  | { action: "migrate"; reason: string };

export function normaliseHost(url: string): string {
  return new URL(url).hostname.toLowerCase().replace("-pooler.", ".");
}

/** Pure decision, unit-tested: what a preview build may do with the database it was given. */
export function decidePreview(currentHost: string, marker: { kind: string; host: string } | null): MarkerDecision {
  if (!marker) return { action: "refuse", reason: "no environment marker in this database, so it may not be a preview branch" };
  if (marker.host === currentHost) {
    if (marker.kind === "preview") return { action: "migrate", reason: "staging branch prepared earlier" };
    return { action: "refuse", reason: "this is the production database" };
  }
  if (marker.kind === "production") return { action: "reset", reason: "fresh copy of production on its own branch" };
  return { action: "refuse", reason: `marker for another ${marker.kind} database` };
}

const MARKER_DDL = `
  create schema if not exists ops;
  revoke all on schema ops from public;
  create table if not exists ops.environment_marker (
    id int primary key check (id = 1),
    kind text not null check (kind in ('production','preview')),
    host text not null,
    recorded_at timestamptz not null default now()
  );`;

async function readMarker(c: pg.Client) {
  const exists = await c.query(`select to_regclass('ops.environment_marker') as t`);
  if (!exists.rows[0]?.t) return null;
  const r = await c.query(`select kind, host from ops.environment_marker where id = 1`);
  return (r.rows[0] as { kind: string; host: string } | undefined) ?? null;
}

async function writeMarker(c: pg.Client, kind: "production" | "preview", host: string) {
  await c.query(MARKER_DDL);
  await c.query(
    `insert into ops.environment_marker (id, kind, host) values (1, $1, $2)
     on conflict (id) do update set kind = excluded.kind, host = excluded.host, recorded_at = now()`,
    [kind, host],
  );
}

async function main(cmd: string | undefined) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const host = normaliseHost(url);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (cmd === "record-production") {
      if (process.env.VERCEL_ENV !== "production") throw new Error("record-production runs only in a production build");
      await writeMarker(c, "production", host);
      console.log(JSON.stringify({ level: "info", msg: "production marker recorded" }));
      return 0;
    }
    if (cmd === "prepare-preview") {
      if (process.env.VERCEL_ENV === "production") throw new Error("prepare-preview never runs in a production build");
      const d = decidePreview(host, await readMarker(c));
      if (d.action === "refuse") {
        console.log(`skip: ${d.reason}`);
        return 3;
      }
      if (d.action === "reset") {
        // Only reachable on a database whose host differs from the one production recorded.
        await c.query("drop schema if exists drizzle cascade");
        await c.query("drop schema if exists public cascade");
        await c.query("create schema public");
        await writeMarker(c, "preview", host);
      }
      console.log(`ready: ${d.reason}`);
      return 0;
    }
    throw new Error("usage: env-marker.ts record-production | prepare-preview");
  } finally {
    await c.end();
  }
}

const invokedDirectly = process.argv[1] && /env-marker\.ts$/.test(process.argv[1]);
if (invokedDirectly) {
  main(process.argv[2]).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
