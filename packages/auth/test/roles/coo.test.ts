/**
 * Tester for the COO (docs/review/ROLE_REVIEW.md section 2): the daily machine, deadlines,
 * controls that run without someone remembering, and the indicators that show it.
 * No COO role exists (X-1); the tester uses risk and compliance and the platform admin.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { and, desc, eq } from "drizzle-orm";
import { ageBucket, computeKris, createDeal, defineJob, kriDashboard, ragFor, runJob, setManager } from "@msme/core";
import { SYSTEM_CONTEXT, authUser, closeDb, devOutbox, exceptions, getDb, jobRuns, reconBreaks, reconRuns, slaTimers, tasks, withTenant } from "@msme/db";
import { loadEnv } from "@msme/config";
import { A, CASTINGS, PLATFORM, ctxFor, gap, newUser, orgId } from "./_fixtures";

afterAll(() => closeDb());

let dealId = "";

beforeAll(async () => {
  const d = await createDeal(await ctxFor(A.rm), { name: "COO deadline deal (synthetic)", borrowerOrgId: await orgId(CASTINGS), amountRupees: 15_000_000, loanType: "Term loan" });
  dealId = d.id;
});

const env = { DATABASE_URL: "postgres://u:p@localhost:5432/db", BETTER_AUTH_SECRET: "x".repeat(40), FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") };

describe("COO: controls run on time and show in the indicators", () => {
  it("every daily job runs and leaves a record", async () => {
    for (const job of ["audit.verify_chain", "workflow.sla_check", "controls.exception_ageing", "controls.kri_snapshot", "finance.reconcile", "monitoring.run", "grievances.escalate", "consents.expire"]) {
      await runJob(job);
      const [last] = await getDb().select().from(jobRuns).where(eq(jobRuns.job, job)).orderBy(desc(jobRuns.startedAt)).limit(1);
      expect({ job, status: last?.status }).toEqual({ job, status: "succeeded" });
    }
  });

  it("a missed deadline escalates once, and a second miss becomes a high exception", async () => {
    const db = getDb();
    const [t] = await db.select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.status, "open")));
    expect(t).toBeDefined();
    await db.update(slaTimers).set({ dueAt: new Date(Date.now() - 60_000) }).where(eq(slaTimers.taskId, t!.id));
    await runJob("workflow.sla_check");
    let [timer] = await db.select().from(slaTimers).where(eq(slaTimers.taskId, t!.id));
    expect(timer!.breachCount).toBe(1);
    expect(timer!.escalatedToRole).toBeTruthy();
    await db.update(slaTimers).set({ dueAt: new Date(Date.now() - 60_000) }).where(eq(slaTimers.taskId, t!.id));
    await runJob("workflow.sla_check");
    [timer] = await db.select().from(slaTimers).where(eq(slaTimers.taskId, t!.id));
    expect(timer!.breachCount).toBe(2);
    const [ex] = await db.select().from(exceptions).where(eq(exceptions.id, timer!.exceptionId!));
    expect(ex).toMatchObject({ code: "SLA_BREACHED_TWICE", severity: "high", status: "open" });
  });

  it("a failed job is recorded and counted in the indicators", async () => {
    defineJob("roles.always_fails", "COO tester: a job that fails", async () => {
      throw new Error("synthetic failure");
    });
    await runJob("roles.always_fails").catch(() => undefined);
    const [last] = await getDb().select().from(jobRuns).where(eq(jobRuns.job, "roles.always_fails")).orderBy(desc(jobRuns.startedAt)).limit(1);
    expect(last?.status).toBe("failed");
    const kris = await withTenant(SYSTEM_CONTEXT, (tx) => computeKris(tx));
    expect(kris.find((k) => k.key === "failed_jobs_7_days")!.value).toBeGreaterThanOrEqual(1);
  });

  it("exceptions are aged into buckets the dashboard can show", () => {
    const now = new Date("2026-12-24T00:00:00Z");
    const d = (days: number) => new Date(now.getTime() - days * 86_400_000);
    expect(new Set([ageBucket(d(1), now), ageBucket(d(10), now), ageBucket(d(45), now)]).size).toBe(3);
  });

  it("risk and compliance sees the indicator dashboard; a relationship manager does not", async () => {
    await expect(kriDashboard(await ctxFor(A.risk))).resolves.toBeDefined();
    await expect(kriDashboard(await ctxFor(A.rm))).rejects.toMatchObject({ code: "NO_PERMISSION" });
  });

  it("an open reconciliation break is counted in the 'Reconciliation breaks' indicator (fixed: DEF-1)", async () => {
    const db = getDb();
    const [run] = await db.insert(reconRuns).values({ kind: "disbursement_invoice_receipt", checked: 1, breaks: 1 }).returning();
    await db.insert(reconBreaks).values({ runId: run!.id, kind: "disbursement_invoice_receipt", code: "MISSING_RECEIPT", detail: { synthetic: true } });
    const kris = await withTenant(SYSTEM_CONTEXT, (tx) => computeKris(tx));
    expect(kris.find((k) => k.key === "reconciliation_breaks")!.value).toBeGreaterThanOrEqual(1);
  });

  it("the production environment refuses to start without the secret that lets the daily jobs run", () => {
    expect(() => loadEnv({ ...env, APP_ENV: "production-poc", BLOB_STORE_ID: "store_test" })).toThrow(/CRON_SECRET/);
    expect(() => loadEnv({ ...env, APP_ENV: "production-poc", BLOB_STORE_ID: "store_test", CRON_SECRET: "short" })).toThrow(/CRON_SECRET/);
    expect(loadEnv({ ...env, APP_ENV: "production-poc", BLOB_STORE_ID: "store_test", CRON_SECRET: "c".repeat(32) }).CRON_SECRET).toHaveLength(32);
    // The deploy script stops the build first, so a bad secret never replaces a working deployment.
    expect(readFileSync(new URL("../../../../scripts/vercel-build.sh", import.meta.url), "utf8")).toMatch(/CRON_SECRET of at least 16 characters/);
  });

  it("a missed deadline escalates to the owner's named manager, not only to a role", async () => {
    const db = getDb();
    const platform = await orgId(PLATFORM);
    const owner = await newUser(platform, "relationship_manager", "Late Owner");
    const boss = await newUser(platform, "sales_head", "Named Manager");
    const admin = await ctxFor(A.admin);
    await expect(setManager(admin, { userId: owner.principal.userId, orgId: platform, managerUserId: owner.principal.userId })).rejects.toMatchObject({ code: "INVALID" });
    await setManager(admin, { userId: owner.principal.userId, orgId: platform, managerUserId: boss.principal.userId });
    await expect(setManager(admin, { userId: boss.principal.userId, orgId: platform, managerUserId: owner.principal.userId })).rejects.toMatchObject({ code: "INVALID" });
    const d = await createDeal(await ctxFor(A.rm), { name: "COO manager escalation (synthetic)", borrowerOrgId: await orgId(CASTINGS), amountRupees: 20_000_000, loanType: "Term loan" });
    const [t] = await db.select().from(tasks).where(and(eq(tasks.dealId, d.id), eq(tasks.status, "open")));
    await db.update(tasks).set({ assigneeUserId: owner.principal.userId }).where(eq(tasks.id, t!.id));
    await db.update(slaTimers).set({ dueAt: new Date(Date.now() - 60_000) }).where(eq(slaTimers.taskId, t!.id));
    await runJob("workflow.sla_check");
    const [bossUser] = await db.select().from(authUser).where(eq(authUser.id, boss.principal.userId));
    const mail = await db.select().from(devOutbox).where(eq(devOutbox.recipient, bossUser!.email.toLowerCase()));
    expect(mail.some((m) => (m.body ?? "").includes(t!.title) && (m.subject ?? "").includes("Late Owner"))).toBe(true);
  });

  it("the indicators include on-time performance by stage, where lower is worse", async () => {
    const kris = await withTenant(SYSTEM_CONTEXT, (tx) => computeKris(tx));
    const k = kris.find((x) => x.key === "on_time_pct_by_stage")!;
    expect(k).toBeDefined();
    expect(k.value).toBeGreaterThanOrEqual(0);
    expect(k.value).toBeLessThanOrEqual(100);
    const breakdown = (k as { breakdown?: { stage: string; onTimePct: number }[] }).breakdown ?? [];
    if (breakdown.length) expect(k.value).toBe(Math.min(...breakdown.map((b) => b.onTimePct)));
    expect(ragFor(70, { amber: 90, red: 75 }, true)).toBe("red");
    expect(ragFor(80, { amber: 90, red: 75 }, true)).toBe("amber");
    expect(ragFor(95, { amber: 90, red: 75 }, true)).toBe("green");
  });
});
