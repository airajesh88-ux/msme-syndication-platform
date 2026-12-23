import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { verifyAuditChain, writeAudit } from "@msme/audit";
import { closeDb, getDb, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { runJob } from "@msme/core";

afterAll(() => closeDb());

async function tamper(statement: ReturnType<typeof sql>) {
  // Simulates someone with direct database access bypassing the application.
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`set local app.audit_maintenance = 'on'`);
    await tx.execute(statement);
  });
}

describe("audit hash chain (M1 acceptance)", () => {
  it("links events and verifies an intact chain", async () => {
    for (let i = 0; i < 5; i++) {
      await withTenant(SYSTEM_CONTEXT, (tx) => writeAudit(tx, { userId: null, orgId: null }, { action: "test.event", entityType: "test", entityId: String(i), after: { i, nested: { b: 2, a: 1 } } }));
    }
    const breaks = await withTenant(SYSTEM_CONTEXT, (tx) => verifyAuditChain(tx));
    expect(breaks).toEqual([]);
  });

  it("redacts sensitive fields before they reach the log", async () => {
    await withTenant(SYSTEM_CONTEXT, (tx) => writeAudit(tx, { userId: null, orgId: null }, { action: "test.redact", entityType: "test", after: { password: "hunter2-hunter2", pan: "ABCDE1234F", ok: 1 } }));
    const r = await getDb().execute(sql`select after from audit_events where action = 'test.redact'`);
    expect(JSON.stringify(r.rows[0])).not.toContain("ABCDE1234F");
    expect(JSON.stringify(r.rows[0])).not.toContain("hunter2");
  });

  it("serialises concurrent writers into one chain", async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => withTenant(SYSTEM_CONTEXT, (tx) => writeAudit(tx, { userId: null, orgId: null }, { action: "test.concurrent", entityType: "test", entityId: String(i) }))),
    );
    expect(await withTenant(SYSTEM_CONTEXT, (tx) => verifyAuditChain(tx))).toEqual([]);
  });

  it("the nightly job passes on an intact chain", async () => {
    const r = await runJob("audit.verify_chain");
    expect(r.status).toBe("succeeded");
    expect((r as unknown as { detail: { intact: boolean } }).detail.intact).toBe(true);
  });

  it("detects a tampered row and raises a critical exception", async () => {
    await tamper(sql`update audit_events set after = '{"i": 999}'::jsonb where seq = (select min(seq) from audit_events where action = 'test.event')`);
    const breaks = await withTenant(SYSTEM_CONTEXT, (tx) => verifyAuditChain(tx));
    expect(breaks.length).toBe(1);
    expect(breaks[0]!.problem).toMatch(/hash does not match/);
    const r = await runJob("audit.verify_chain");
    expect((r as unknown as { detail: { intact: boolean } }).detail.intact).toBe(false);
    const ex = await getDb().execute(sql`select code, severity from exceptions where code = 'AUDIT_CHAIN_BROKEN'`);
    expect(ex.rows[0]).toEqual({ code: "AUDIT_CHAIN_BROKEN", severity: "critical" });
  });

  it("detects a deleted row in the middle of the chain", async () => {
    await tamper(sql`delete from audit_events where seq = (select max(seq) - 3 from audit_events)`);
    const breaks = await withTenant(SYSTEM_CONTEXT, (tx) => verifyAuditChain(tx));
    expect(breaks.some((b) => /prev_hash/.test(b.problem))).toBe(true);
  });
});
