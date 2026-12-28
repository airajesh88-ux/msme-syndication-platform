import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const globalForDb = globalThis as unknown as { __msmePool?: pg.Pool; __msmeDb?: Db; __msmeNested?: { pool: pg.Pool; db: Db }[] };

/**
 * Hosted Postgres URLs (Neon) say sslmode=require, which node-postgres already treats as
 * verify-full and warns about on every cold start. Saying verify-full keeps the same, stricter
 * behaviour without the warning filling the error logs.
 */
export function normaliseSslMode(url: string, env = process.env.APP_ENV ?? "local") {
  // A connection without TLS (or one that would quietly fall back to plain text) is only for a database on this machine.
  if (/[?&]sslmode=(disable|allow)(?=&|$)/.test(url) && env !== "local" && env !== "test") {
    throw new Error(`DATABASE_URL turns TLS off (sslmode=disable or allow), which is only allowed when APP_ENV is local or test (it is ${env})`);
  }
  if (!/[?&]sslmode=/.test(url) && env !== "local" && env !== "test") {
    // A hosted URL that names no TLS mode would connect in plain text; insist on verified TLS instead.
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      /* not a URL the checks below can read; leave it to the driver */
    }
    if (host && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) return `${url}${url.includes("?") ? "&" : "?"}sslmode=verify-full`;
  }
  return url.replace(/([?&])sslmode=(prefer|require|verify-ca)(?=&|$)/, "$1sslmode=verify-full");
}

export function getPool(url = process.env.DATABASE_URL): pg.Pool {
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!globalForDb.__msmePool) {
    globalForDb.__msmePool = new pg.Pool({
      connectionString: normaliseSslMode(url),
      max: Number(process.env.DB_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
      // A request waiting this long for a connection fails with an error rather than hanging.
      connectionTimeoutMillis: 15_000,
    });
  }
  return globalForDb.__msmePool;
}

/**
 * Some services open a short platform transaction while their caller's transaction is still open
 * (for example a borrower page reading configuration). If both took connections from one pool, a
 * burst of such requests could hold every connection and wait for one more forever. Each nesting
 * level therefore has its own small pool, so an inner transaction never waits on an outer one.
 */
function dbAtDepth(depth: number): Db {
  if (depth === 0) return getDb();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const nested = (globalForDb.__msmeNested ??= []);
  if (depth > 4) throw new Error("Transactions nested too deeply");
  if (!nested[depth]) {
    const pool = new pg.Pool({ connectionString: normaliseSslMode(url), max: Number(process.env.DB_POOL_MAX_NESTED ?? 3), idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 });
    nested[depth] = { pool, db: drizzle(pool, { schema }) };
  }
  return nested[depth]!.db;
}
const depthStore = new AsyncLocalStorage<number>();

/**
 * Owner connection. Used only by the identity library (Better Auth), migrations and
 * seed. Business code must use withTenant(), which applies RLS and table grants.
 */
export function getDb(): Db {
  if (!globalForDb.__msmeDb) globalForDb.__msmeDb = drizzle(getPool(), { schema });
  return globalForDb.__msmeDb;
}

export async function closeDb() {
  for (const n of globalForDb.__msmeNested ?? []) await n?.pool.end();
  globalForDb.__msmeNested = undefined;
  await globalForDb.__msmePool?.end();
  globalForDb.__msmePool = undefined;
  globalForDb.__msmeDb = undefined;
}

export interface TenantContext {
  userId: string | null;
  /** Active organisation the request acts in. */
  orgId: string | null;
  /** True when the active organisation is the platform (staff) organisation. */
  platform: boolean;
  requestId?: string;
}

const APP_ROLE = () => process.env.DB_APP_ROLE ?? "app_rw";
const ROLE_RE = /^[a-z_][a-z0-9_]*$/;

/**
 * Runs fn in a transaction as the restricted application role with the tenant
 * context set, so Postgres row-level security and grants apply (SPEC 5.1).
 */
export async function withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const role = APP_ROLE();
  if (!ROLE_RE.test(role)) throw new Error("Invalid DB_APP_ROLE");
  const depth = depthStore.getStore() ?? 0;
  return dbAtDepth(depth).transaction(async (tx) => {
    // One round trip: set_config('role', ..., true) is SET LOCAL ROLE. This matters when the
    // database is far from the app, since every statement pays the network latency.
    await tx.execute(sql`select
      set_config('role', ${role}, true),
      set_config('app.user_id', ${ctx.userId ?? ""}, true),
      set_config('app.org_id', ${ctx.orgId ?? ""}, true),
      set_config('app.platform', ${ctx.platform ? "on" : "off"}, true),
      set_config('app.request_id', ${ctx.requestId ?? ""}, true),
      set_config('statement_timeout', '30s', true)`);
    // statement_timeout: a stuck query gives up after 30 seconds instead of holding a connection
    // until the hosting platform stops the function.
    return depthStore.run(depth + 1, () => fn(tx));
  });
}

/** System context for scheduled jobs: platform scope, no user. */
export const SYSTEM_CONTEXT: TenantContext = { userId: null, orgId: null, platform: true };

export { schema };
