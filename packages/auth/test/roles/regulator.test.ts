/**
 * Tester for a regulator's inspection (docs/review/ROLE_REVIEW.md section 11): accountability,
 * a complete and tamper-evident record, fair treatment of borrowers, data in India, and access for
 * an inspector. No inspector role exists (X-1); the tester uses the read-only auditor account.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { and, desc, eq, sql } from "drizzle-orm";
import { approvePayout, assignRole, clearException, createDeal, inspectionPack, listVendors, loadPrincipal, myGrievances, raiseGrievance, reviewVendor, searchAudit, setUserStatus, transitionDeal, verifyChainNow } from "@msme/core";
import { auditEvents, authUser, closeDb, devOutbox, getDb, memberships, memoDecisions, workflowTransitions, workflowInstances } from "@msme/db";
import { ROLES } from "@msme/authz";
import { A, CASTINGS, PLATFORM, ctxFor, demoDeal, gap, newUser, orgId, refused, show, userId } from "./_fixtures";

afterAll(() => closeDb());

const root = new URL("../../../../", import.meta.url);
const file = (p: string) => readFileSync(new URL(p, root), "utf8");
let approved: { id: string };

beforeAll(async () => {
  approved = await demoDeal("Regulator inspection deal", { amountRupees: 20_000_000, toRoom: true });
}, 180_000);

describe("Regulator: the record, accountability and fair treatment", () => {
  it("the inspector's seat reads the audit log and verifies its chain, and can change nothing", async () => {
    const insp = await ctxFor(A.auditor);
    const rows = await searchAudit(insp, { limit: 50 });
    expect(show(rows).length).toBeGreaterThan(10);
    await expect(verifyChainNow(insp)).resolves.toBeInstanceOf(Array);
    await refused(createDeal(insp, { name: "Inspector deal", borrowerOrgId: await orgId(CASTINGS), amountRupees: 10_000_000, loanType: "Term loan" }), "NO_PERMISSION", "READ_ONLY");
    await refused(setUserStatus(insp, await userId(A.rm), "deactivated", "Inspector trying to deactivate"), "NO_PERMISSION", "READ_ONLY");
    await refused(approvePayout(insp, { payoutId: crypto.randomUUID() }), "NO_PERMISSION", "READ_ONLY", "NOT_FOUND");
    await refused(clearException(insp, { id: crypto.randomUUID(), note: "Inspector cannot clear" }), "NO_PERMISSION", "READ_ONLY");
  });

  it("every refusal of an action is itself on the record", async () => {
    const before = (await getDb().select({ n: sql<number>`count(*)::int` }).from(auditEvents).where(eq(auditEvents.action, "authz.denied")))[0]!.n;
    await refused(transitionDeal(await ctxFor(A.rm), { dealId: approved.id, to: "outreach" }), "NO_PERMISSION", "GUARD_FAILED", "ILLEGAL_TRANSITION", "NO_LENDER");
    await refused(createDeal(await ctxFor(A.auditor), { name: "Denied", borrowerOrgId: await orgId(CASTINGS), amountRupees: 10_000_000, loanType: "Term loan" }), "NO_PERMISSION", "READ_ONLY");
    const after = (await getDb().select({ n: sql<number>`count(*)::int` }).from(auditEvents).where(eq(auditEvents.action, "authz.denied")))[0]!.n;
    expect(after).toBeGreaterThan(before);
  });

  it("each credit approval names a person; no deal reaches 'approved' without a recorded human decision", async () => {
    const [dec] = await getDb().select().from(memoDecisions).where(and(eq(memoDecisions.dealId, approved.id), eq(memoDecisions.decision, "approve")));
    expect(dec!.deciderId).toBeTruthy();
    const [wf] = await getDb().select().from(workflowInstances).where(eq(workflowInstances.entityId, approved.id));
    const [move] = await getDb().select().from(workflowTransitions).where(and(eq(workflowTransitions.instanceId, wf!.id), eq(workflowTransitions.toState, "approved")));
    expect(move!.actorUserId).toBe(dec!.deciderId);
  });

  it("audit entries carry who, from which network address, and a request reference", async () => {
    const [ev] = await getDb().select().from(auditEvents).where(eq(auditEvents.entityId, approved.id)).orderBy(desc(auditEvents.seq)).limit(1);
    expect(ev!.actorUserId).toBeTruthy();
    expect(ev).toHaveProperty("ip");
    expect(ev).toHaveProperty("requestId");
    expect(ev!.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a borrower's complaint gets a reference and a deadline", async () => {
    const g = await raiseGrievance(await ctxFor(A.owner), { category: "conduct", description: "A staff member asked us to pay a fee in cash (synthetic sample)." });
    const mine = await myGrievances(await ctxFor(A.owner));
    expect(mine.find((x) => x.id === g.id)?.dueAt).toBeTruthy();
  });

  it("risk and compliance is told when a borrower raises a complaint (fixed: DEF-5)", async () => {
    const g = await raiseGrievance(await ctxFor(A.owner), { category: "conduct", description: "Second sample complaint to check the notice (synthetic)." });
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.risk)).orderBy(desc(devOutbox.createdAt)).limit(5);
    expect(show(mail)).toContain(g.ref);
  });

  gap("REG-1", "borrower data and the app run in India", () => {
    const regions = JSON.parse(file("apps/web/vercel.json")).regions as string[];
    expect(regions.every((r) => ["bom1", "hyd1"].includes(r))).toBe(true);
  });

  it("a complaint acknowledgement names the grievance redressal officer and the escalation route outside the arranger", async () => {
    await raiseGrievance(await ctxFor(A.owner), { category: "service", description: "We have not heard back on our documents for two weeks (synthetic)." });
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, A.owner)).orderBy(desc(devOutbox.createdAt)).limit(3);
    expect(show(mail)).toMatch(/grievance (redressal )?officer/i);
    expect(show(mail)).toMatch(/escalate/i);
  });

  it("an inspection pack can be produced: a dated, read-only extract of decisions, complaints, exceptions and the audit chain", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const pack = await inspectionPack(await ctxFor(A.auditor), { from, to: today });
    expect(pack.generatedAt.slice(0, 10)).toBe(today);
    expect(pack.creditDecisions.length).toBeGreaterThan(0);
    expect(pack.complaints.length).toBeGreaterThan(0);
    expect(typeof pack.auditChain.intact).toBe("boolean");
    await refused(inspectionPack(await ctxFor(A.auditor), { from: "2020-01-01", to: today }), "BAD_DATE");
    await refused(inspectionPack(await ctxFor(A.rm), { from, to: today }), "NO_PERMISSION");
    const [ev] = await getDb().select().from(auditEvents).where(eq(auditEvents.action, "inspection_pack.generated")).orderBy(desc(auditEvents.occurredAt)).limit(1);
    expect(ev).toBeDefined();
  });

  it("the arranger keeps a register of its vendors and data processors and their due diligence", async () => {
    const list = await listVendors(await ctxFor(A.auditor));
    expect(list.map((v) => v.name)).toEqual(expect.arrayContaining(["Vercel", "Neon", "GitHub"]));
    expect(list.find((v) => v.name === "Neon")!.dataLocation).toMatch(/United States/);
    const neon = list.find((v) => v.name === "Neon")!;
    await refused(reviewVendor(await ctxFor(A.auditor), { vendorId: neon.id, dueDiligence: "in_progress", contractSigned: false, dpaSigned: false }), "NO_PERMISSION", "READ_ONLY");
    await refused(reviewVendor(await ctxFor(A.risk), { vendorId: neon.id, dueDiligence: "done", contractSigned: false, dpaSigned: false }), "REASON_REQUIRED");
    await reviewVendor(await ctxFor(A.risk), { vendorId: neon.id, dueDiligence: "in_progress", contractSigned: false, dpaSigned: false, notes: "Security report requested (synthetic)" });
    const [ev] = await getDb().select().from(auditEvents).where(and(eq(auditEvents.action, "vendor.reviewed"), eq(auditEvents.entityId, neon.id)));
    expect(ev).toBeDefined();
  });

  it("an inspector role gives read-only access for a fixed period only", async () => {
    expect(Object.keys(ROLES)).toContain("inspector");
    const platform = await orgId(PLATFORM);
    const insp = await newUser(platform, "auditor", "Inspector Candidate");
    await refused(assignRole(await ctxFor(A.admin), { userId: insp.principal.userId, orgId: platform, roleKey: "inspector", reason: "Supervisory inspection" }), "EXPIRY_REQUIRED");
    await refused(assignRole(await ctxFor(A.admin), { userId: insp.principal.userId, orgId: platform, roleKey: "inspector", expiresOn: "2099-01-01", reason: "Supervisory inspection" }), "BAD_DATE");
    // A membership past its end date no longer counts.
    const [u] = await getDb().insert(authUser).values({ id: crypto.randomUUID(), name: "Expired Inspector", email: `expired-inspector-${Date.now()}@roles.example.test` }).returning();
    await getDb().insert(memberships).values({ userId: u!.id, orgId: platform, roleKey: "inspector", expiresAt: new Date(Date.now() - 60_000) });
    expect(await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() })).toBeNull();
  });
});
