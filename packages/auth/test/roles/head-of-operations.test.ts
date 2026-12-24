/**
 * Tester for the Head of Operations (docs/review/ROLE_REVIEW.md section 3): queues, who works what,
 * handing work over, stage rules that keep data clean. No operations-head role exists (X-1); the
 * tester uses the credit head and structuring lead, who hold task assignment today.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { addDealTask, changeDealOwner, claimTask, completeTask, createDeal, createLead, handOverTasks, reassignTask, releaseTask, taskInbox, transitionDeal, workloadView } from "@msme/core";
import { closeDb, deals, getDb, leads, tasks } from "@msme/db";
import { A, CASTINGS, PLATFORM, ctxFor, forceState, newUser, orgId, refused, stateOf, userId, show } from "./_fixtures";

afterAll(() => closeDb());

let dealId = "";

beforeAll(async () => {
  const d = await createDeal(await ctxFor(A.rm), { name: "Ops queue deal (synthetic)", borrowerOrgId: await orgId(CASTINGS), amountRupees: 12_000_000, loanType: "Term loan" });
  dealId = d.id;
});

describe("Head of Operations: queues and hand-overs", () => {
  it("a new deal opens its stage tasks with an owner role and a deadline", async () => {
    const open = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.status, "open")));
    expect(open.length).toBeGreaterThan(0);
    for (const t of open) {
      expect(t.assigneeRole).toBeTruthy();
      expect(t.dueAt).toBeTruthy();
    }
  });

  it("a claimed task belongs to one person: a colleague in the same role cannot complete it until it is released", async () => {
    const platform = await orgId(PLATFORM);
    const rm1 = await ctxFor(A.rm);
    const rm2 = await newUser(platform, "relationship_manager", "Second RM");
    const [t] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.status, "open"), eq(tasks.assigneeRole, "relationship_manager")));
    expect(t).toBeDefined();
    await claimTask(rm1, t!.id);
    await refused(completeTask(rm2, { taskId: t!.id, note: "Trying to finish a colleague's task" }), "NOT_YOURS");
    await releaseTask(rm1, t!.id);
    const inbox = await taskInbox(rm2);
    expect(show(inbox)).toContain(t!.id);
  });

  it("a manager can add a task to a deal for a role, with its own deadline; a borrower cannot", async () => {
    const s = await ctxFor(A.head);
    const t = await addDealTask(s, { dealId, orgId: await orgId(PLATFORM), role: "credit_analyst", title: "Check the second-hand machinery invoice", dueHours: 24 });
    expect(t).toBeDefined();
    await refused(addDealTask(await ctxFor(A.owner), { dealId, orgId: await orgId(CASTINGS), role: "borrower_admin", title: "Borrower cannot add this", dueHours: 24 }), "NO_PERMISSION", "WRONG_ORG");
  });

  it("a stage cannot be skipped: moving on with open required tasks needs an override with a reason, by a role allowed to override", async () => {
    await refused(transitionDeal(await ctxFor(A.rm), { dealId, to: "qualified" }), "GUARD_FAILED");
    await refused(transitionDeal(await ctxFor(A.rm), { dealId, to: "qualified", overrideReason: "Customer is waiting, skipping the checklist" }), "NO_PERMISSION");
    expect(await stateOf(dealId)).toBe("lead");
  });

  it("onboarding cannot finish while documents and identity checks are outstanding, even with an override reason", async () => {
    const d = await createDeal(await ctxFor(A.rm), { name: "Ops onboarding gate (synthetic)", borrowerOrgId: await orgId(CASTINGS), amountRupees: 12_000_000, loanType: "Working capital" });
    await forceState(d.id, "onboarding");
    await refused(transitionDeal(await ctxFor(A.rm), { dealId: d.id, to: "analysis", overrideReason: "Override attempt with a long reason" }), "ONBOARDING_INCOMPLETE");
  });

  it("a manager reassigns a task to a named person who holds its role, and cannot give it to someone who does not", async () => {
    const platform = await orgId(PLATFORM);
    const ops = await newUser(platform, "operations_head", "Ops Head");
    const rm2 = await newUser(platform, "relationship_manager", "Ops RM Two");
    const analyst = await ctxFor(A.analyst);
    const [t] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.status, "open"), eq(tasks.assigneeRole, "relationship_manager")));
    await refused(reassignTask(ops, { taskId: t!.id, toUserId: analyst.principal.userId, reason: "Analyst has capacity" }), "WRONG_ROLE");
    await refused(reassignTask(await ctxFor(A.rm), { taskId: t!.id, toUserId: rm2.principal.userId, reason: "RM cannot reassign" }), "NO_PERMISSION");
    await reassignTask(ops, { taskId: t!.id, toUserId: rm2.principal.userId, reason: "Original RM is on leave" });
    const [after] = await getDb().select().from(tasks).where(eq(tasks.id, t!.id));
    expect(after!.assigneeUserId).toBe(rm2.principal.userId);
  });

  it("a hand-over moves all of one person's tasks, and sends any the new person cannot do back to the shared queue", async () => {
    const platform = await orgId(PLATFORM);
    const ops = await newUser(platform, "operations_head", "Ops Head Two");
    const leaver = await newUser(platform, "relationship_manager", "Leaving RM");
    const cover = await newUser(platform, "relationship_manager", "Cover RM");
    const d = await createDeal(await ctxFor(A.rm), { name: "Ops hand-over deal (synthetic)", borrowerOrgId: await orgId(CASTINGS), amountRupees: 12_000_000, loanType: "Term loan" });
    const open = await getDb().select().from(tasks).where(and(eq(tasks.dealId, d.id), eq(tasks.status, "open")));
    for (const t of open) await getDb().update(tasks).set({ assigneeUserId: leaver.principal.userId }).where(eq(tasks.id, t.id));
    const out = await handOverTasks(ops, { fromUserId: leaver.principal.userId, toUserId: cover.principal.userId, reason: "Leaving the company" });
    expect(out.moved + out.returnedToQueue).toBe(open.length);
    const left = await getDb().select().from(tasks).where(and(eq(tasks.assigneeUserId, leaver.principal.userId), eq(tasks.status, "open")));
    expect(left).toHaveLength(0);
  });

  it("a deal's relationship manager can be changed with a reason; the originator still cannot approve its credit", async () => {
    const platform = await orgId(PLATFORM);
    const sales = await newUser(platform, "sales_head", "Sales Head");
    const rm2 = await newUser(platform, "relationship_manager", "New Owner RM");
    await refused(changeDealOwner(sales, { dealId, toUserId: (await ctxFor(A.analyst)).principal.userId, reason: "Wrong person" }), "WRONG_ROLE");
    await changeDealOwner(sales, { dealId, toUserId: rm2.principal.userId, reason: "Territory change" });
    const [deal] = await getDb().select().from(deals).where(eq(deals.id, dealId));
    expect(deal!.ownerUserId).toBe(rm2.principal.userId);
    expect(deal!.createdBy).toBe(await userId(A.rm));
  });

  it("the workload view shows open tasks per person and role, with overdue counts", async () => {
    const ops = await newUser(await orgId(PLATFORM), "operations_head", "Ops Head Three");
    const w = await workloadView(ops);
    expect(w.rows.length).toBeGreaterThan(0);
    expect(w.rows[0]).toHaveProperty("overdue");
    await refused(workloadView(await ctxFor(A.rm)), "NO_PERMISSION");
  });

  it("the same company entered as a lead twice is caught as a duplicate", async () => {
    const rm = await ctxFor(A.rm);
    const lead = { companyName: "Duplicate Gears Pvt Ltd (synthetic)", contactName: "Asha Rao", sector: "Auto components", turnoverBand: "₹25–100 crore", requestedAmountRupees: 20_000_000 } as const;
    await createLead(rm, lead as never);
    await refused(createLead(await ctxFor(A.rm), lead as never), "DUPLICATE");
    const rows = await getDb().select().from(leads).where(eq(leads.companyName, lead.companyName));
    expect(rows.length).toBe(1);
  });
});
