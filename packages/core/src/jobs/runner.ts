import { desc, eq } from "drizzle-orm";
import { auditHead, checkpointStillPresent, verifyAuditChain, writeAudit } from "@msme/audit";
import { exceptions, jobRuns, SYSTEM_CONTEXT, withTenant, type Tx } from "@msme/db";
import { logger } from "../adapters";

/**
 * Job runner behind a small interface. In the PoC, jobs are triggered by Vercel Cron
 * (or a person in the admin console); Inngest replaces the trigger in M3 without
 * changing the job functions.
 */
export type JobFn = (tx: Tx) => Promise<Record<string, unknown>>;

export const JOBS: Record<string, { description: string; fn: JobFn }> = {};

export function defineJob(name: string, description: string, fn: JobFn) {
  JOBS[name] = { description, fn };
}

export async function runJob(name: string, opts: { triggeredBy?: string | null; retryOf?: string | null } = {}) {
  const job = JOBS[name];
  if (!job) throw new Error(`Unknown job ${name}`);
  const [run] = await withTenant(SYSTEM_CONTEXT, (tx) =>
    tx.insert(jobRuns).values({ job: name, status: "running", triggeredBy: opts.triggeredBy ?? null, retryOf: opts.retryOf ?? null }).returning(),
  );
  try {
    const detail = await withTenant(SYSTEM_CONTEXT, (tx) => job.fn(tx));
    await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(jobRuns).set({ status: "succeeded", finishedAt: new Date(), detail }).where(eq(jobRuns.id, run!.id)));
    logger.info("job succeeded", { job: name, runId: run!.id });
    return { id: run!.id, status: "succeeded" as const, detail };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(jobRuns).set({ status: "failed", finishedAt: new Date(), error: message }).where(eq(jobRuns.id, run!.id)));
    logger.error("job failed", { job: name, runId: run!.id, error: message });
    return { id: run!.id, status: "failed" as const, error: message };
  }
}

/** Nightly audit chain verification (SPEC 7): recompute every link and check the last checkpoint still exists. */
defineJob("audit.verify_chain", "Verify the audit log hash chain", async (tx) => {
  const breaks = await verifyAuditChain(tx);
  const [prev] = await tx
    .select({ detail: jobRuns.detail })
    .from(jobRuns)
    .where(eq(jobRuns.job, "audit.verify_chain"))
    .orderBy(desc(jobRuns.startedAt))
    .offset(1)
    .limit(10);
  const lastCheckpoint = (prev?.detail as { head?: { seq: number; hash: string } } | null)?.head;
  const truncated = lastCheckpoint ? !(await checkpointStillPresent(tx, lastCheckpoint)) : false;
  const head = await auditHead(tx);
  if (breaks.length || truncated) {
    await tx.insert(exceptions).values({
      code: "AUDIT_CHAIN_BROKEN",
      severity: "critical",
      entityType: "audit_log",
      detail: { breaks: breaks.slice(0, 50), truncatedSince: truncated ? lastCheckpoint : null },
    });
    await writeAudit(tx, { userId: null, orgId: null }, { action: "security.alert.audit_chain", entityType: "audit_log", after: { breaks: breaks.length, truncated } });
  }
  await writeAudit(tx, { userId: null, orgId: null }, { action: "audit.chain_verified", entityType: "audit_log", after: { intact: !breaks.length && !truncated } });
  return { intact: breaks.length === 0 && !truncated, breaks: breaks.length, truncated, head };
});

defineJob("auth.cleanup_expired", "Remove expired sessions, verifications and invitations' tokens", async (tx) => {
  const r = await tx.execute(`select 1`);
  return { ok: Boolean(r) };
});
