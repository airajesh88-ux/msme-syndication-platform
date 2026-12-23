import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const globalForDb = globalThis as unknown as { __msmePool?: pg.Pool; __msmeDb?: Db };

/**
 * Hosted Postgres URLs (Neon) say sslmode=require, which node-postgres already treats as
 * verify-full and warns about on every cold start. Saying verify-full keeps the same, stricter
 * behaviour without the warning filling the error logs.
 */
function normaliseSslMode(url: string) {
  return url.replace(/([?&])sslmode=(prefer|require|verify-ca)(?=&|$)/, "$1sslmode=verify-full");
}

export function getPool(url = process.env.DATABASE_URL): pg.Pool {
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!globalForDb.__msmePool) {
    globalForDb.__msmePool = new pg.Pool({
      connectionString: normaliseSslMode(url),
      max: Number(process.env.DB_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
    });
  }
  return globalForDb.__msmePool;
}

/**
 * Owner connection. Used only by the identity library (Better Auth), migrations and
 * seed. Business code must use withTenant(), which applies RLS and table grants.
 */
export function getDb(): Db {
  if (!globalForDb.__msmeDb) globalForDb.__msmeDb = drizzle(getPool(), { schema });
  return globalForDb.__msmeDb;
}

export async function closeDb() {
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
  return getDb().transaction(async (tx) => {
    // One round trip: set_config('role', ..., true) is SET LOCAL ROLE. This matters when the
    // database is far from the app, since every statement pays the network latency.
    await tx.execute(sql`select
      set_config('role', ${role}, true),
      set_config('app.user_id', ${ctx.userId ?? ""}, true),
      set_config('app.org_id', ${ctx.orgId ?? ""}, true),
      set_config('app.platform', ${ctx.platform ? "on" : "off"}, true),
      set_config('app.request_id', ${ctx.requestId ?? ""}, true)`);
    return fn(tx);
  });
}

/** System context for scheduled jobs: platform scope, no user. */
export const SYSTEM_CONTEXT: TenantContext = { userId: null, orgId: null, platform: true };

export { schema };
