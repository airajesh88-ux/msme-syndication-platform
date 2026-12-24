import { desc, eq, sql } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { adapterHealth, exceptions, jobRuns } from "@msme/db";
import { JOBS, runJob } from "../jobs/runner";
import { act, actorOf, DomainError, type RequestContext } from "../context";

export async function systemHealth(ctx: RequestContext) {
  return act(ctx, "system.health.view", {}, async (tx) => {
    const runs = await tx.select().from(jobRuns).orderBy(desc(jobRuns.startedAt)).limit(100);
    const openExceptions = await tx.select().from(exceptions).where(eq(exceptions.status, "open")).orderBy(desc(exceptions.raisedAt)).limit(50);
    const db = await tx.execute<{ now: string }>(sql`select now()::text as now`);
    const sources = await tx.select().from(adapterHealth);
    const paused = new Map(sources.filter((x) => x.state === "open").map((x) => [x.adapter, x]));
    const dataSources = ["mock-kyc", "mock-gst", "mock-mca", "mock-litigation", "mock-account-aggregator", "mock-bureau"].map((a) => ({ name: `Data: ${a.replace("mock-", "")}`, adapter: `${a} (test data)`, status: paused.has(a) ? `paused: ${paused.get(a)!.lastError ?? "failures"}` : "ok" }));
    return {
      jobs: Object.entries(JOBS).map(([name, j]) => ({ name, description: j.description, last: runs.find((r) => r.job === name) ?? null })),
      runs,
      failed: runs.filter((r) => r.status === "failed"),
      openExceptions,
      database: { ok: true, now: db.rows[0]?.now },
      integrations: [
        { name: "Email", adapter: "outbox (mock)", status: "ok" },
        { name: "SMS", adapter: "outbox (mock)", status: "ok" },
        { name: "KMS", adapter: "local key", status: "ok" },
        ...dataSources,
      ],
    };
  });
}

/** Retry with audit (SPEC 5.6). */
export async function retryJob(ctx: RequestContext, runId: string) {
  const name = await act(ctx, "job.retry", {}, async (tx) => {
    const [run] = await tx.select().from(jobRuns).where(eq(jobRuns.id, runId));
    if (!run) throw new DomainError("NOT_FOUND", "Job run not found");
    await writeAudit(tx, actorOf(ctx), { action: "job.retried", entityType: "job_run", entityId: runId, after: { job: run.job } });
    return run.job;
  });
  return runJob(name, { triggeredBy: ctx.principal.userId, retryOf: runId });
}

export async function runJobNow(ctx: RequestContext, name: string) {
  if (!JOBS[name]) throw new DomainError("NOT_FOUND", "Unknown job");
  await act(ctx, "job.retry", {}, (tx) => writeAudit(tx, actorOf(ctx), { action: "job.run_requested", entityType: "job", entityId: name }));
  return runJob(name, { triggeredBy: ctx.principal.userId });
}
