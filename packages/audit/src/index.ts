import { sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { dataAccessEvents, type Tx } from "@msme/db";

export interface AuditActor {
  userId: string | null;
  orgId: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface AuditEventInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Fields that must never reach the audit log in clear text. */
const REDACT_KEYS = new Set(["password", "secret", "token", "backupCodes", "pan", "accountNumber", "phone", "mobile", "otp"]);

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEYS.has(k) ? "[redacted]" : redact(v);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(redact(v)));

/**
 * Appends one event to the hash-chained audit log inside the caller's transaction,
 * so the audit row commits or rolls back with the change it describes.
 */
export async function writeAudit(tx: Tx, actor: AuditActor, ev: AuditEventInput) {
  const id = uuidv7();
  const res = await tx.execute<{ seq: string; hash: string }>(sql`select * from audit_append(
    ${id}::uuid, ${actor.userId}::uuid, ${actor.orgId}::uuid, ${ev.action}, ${ev.entityType}, ${ev.entityId ?? null},
    ${json(ev.before)}::jsonb, ${json(ev.after)}::jsonb, ${actor.ip ?? null}, ${actor.userAgent ?? null}, ${actor.requestId ?? null})`);
  const row = res.rows[0];
  return { id, seq: Number(row?.seq), hash: row?.hash };
}

export async function writeDataAccess(
  tx: Tx,
  actor: AuditActor,
  ev: { targetOrgId: string | null; entityType: string; entityId?: string | null; purpose?: string },
) {
  await tx.insert(dataAccessEvents).values({
    actorUserId: actor.userId!,
    actorOrgId: actor.orgId,
    targetOrgId: ev.targetOrgId,
    entityType: ev.entityType,
    entityId: ev.entityId ?? null,
    purpose: ev.purpose ?? null,
    requestId: actor.requestId ?? null,
  });
}

export interface ChainBreak {
  seq: number;
  problem: string;
}

/** Recomputes every link of the chain in the database. Empty array = intact. */
export async function verifyAuditChain(tx: Tx): Promise<ChainBreak[]> {
  const res = await tx.execute<{ seq: string; problem: string }>(sql`select * from audit_verify_chain()`);
  return res.rows.map((r) => ({ seq: Number(r.seq), problem: r.problem }));
}

/** Latest link, kept by the nightly job as a checkpoint to detect tail truncation. */
export async function auditHead(tx: Tx): Promise<{ seq: number; hash: string } | null> {
  const res = await tx.execute<{ seq: string; hash: string }>(
    sql`select seq, hash from audit_events order by seq desc limit 1`,
  );
  const r = res.rows[0];
  return r ? { seq: Number(r.seq), hash: r.hash } : null;
}

export async function checkpointStillPresent(tx: Tx, cp: { seq: number; hash: string }): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`select exists(select 1 from audit_events where seq = ${cp.seq} and hash = ${cp.hash}) as ok`,
  );
  return Boolean(res.rows[0]?.ok);
}
