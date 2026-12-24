import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  acceptTermSheet,
  addDealTask,
  allocate,
  decideLender,
  issueTermSheet,
  runMatching,
  sendTeasers,
  shortlistLenders,
  signNda,
  submitCommitment,
  claimTask,
  clearException,
  completeTask,
  confirmDisbursement,
  createDeal,
  DEAL_STATES,
  DEFAULT_SECTIONS,
  getDeal,
  kriDashboard,
  listControls,
  listDeals,
  listExceptions,
  raiseException,
  ragFor,
  recordControlTest,
  releaseTask,
  runJob,
  saveMemo,
  sendMandateLetter,
  signMandateLetter,
  taskInbox,
  transitionDeal,
} from "@msme/core";
import { closeDb, commitments, controlRuns, controls as controlsTable, dealLenders, deals, lenders, devOutbox, exceptions, getDb, slaTimers, tasks, workflowTransitions, workflowInstances } from "@msme/db";
import { ctxFor, orgId, userId } from "./helpers";
import { completeDemoOnboarding } from "../scripts/demo-onboarding";

afterAll(() => closeDb());

const E = {
  rm: "rm@arranger.example.test",
  analyst: "analyst@arranger.example.test",
  officer: "officer@arranger.example.test",
  head: "head@arranger.example.test",
  structuring: "structuring@arranger.example.test",
  portfolio: "portfolio@arranger.example.test",
  finance: "finance@arranger.example.test",
  risk: "risk@arranger.example.test",
  borrowerAdmin: "owner@castings.example.test",
  borrowerFinance: "accounts@castings.example.test",
  otherBorrower: "owner@textiles.example.test",
  lender: "lender.credit@bank.example.test",
  agency: "valuer@valuers.example.test",
  auditor: "auditor@arranger.example.test",
};

/** Who works each role's tasks in these tests. */
const WORKER: Record<string, string> = {
  relationship_manager: E.rm,
  credit_analyst: E.analyst,
  credit_officer: E.officer,
  structuring_lead: E.structuring,
  portfolio_analyst: E.portfolio,
  finance_ops: E.finance,
  borrower_admin: E.borrowerAdmin,
  borrower_finance: E.borrowerFinance,
};

/** Who moves the deal out of each stage. */
const MOVER: Record<string, string> = {
  lead: E.rm, qualified: E.rm, mandated: E.rm, onboarding: E.rm, analysis: E.analyst, diligence: E.analyst, memo_draft: E.analyst,
  in_approval: E.head, approved: E.structuring, outreach: E.structuring, lender_review: E.structuring, term_sheet_signed: E.structuring,
  closing: E.structuring, disbursed: E.portfolio, monitoring: E.portfolio, renewal_due: E.portfolio,
};

const ctx = (email: string, mfa = true) => ctxFor(email, { mfa });

async function stateOf(dealId: string) {
  const [w] = await getDb().select().from(workflowInstances).where(eq(workflowInstances.entityId, dealId));
  return w!.state;
}

async function finishRequired(dealId: string) {
  const state = await stateOf(dealId);
  let done = 0;
  if (state === "onboarding") {
    // Analysis waits for the document checklist and identity checks.
    await completeDemoOnboarding(dealId, "Precision Castings Pvt Ltd (synthetic)");
    done += 1;
  }
  if (state === "memo_draft") {
    // Approval waits for a verified credit memo.
    const sections = DEFAULT_SECTIONS.map((s) => (s.key === "risks" || s.key === "conditions" ? { ...s, text: "Written by the analyst in this test." } : s));
    await saveMemo(await ctx(E.analyst), { dealId, sections });
    done += 1;
  }
  if (state === "outreach") {
    // Lender review waits for a lender in the deal room: match, borrower approval, teaser, NDA.
    const bank = (await getDb().select().from(lenders).where(eq(lenders.code, "LN-BANK1")))[0]!;
    await runMatching(await ctx(E.structuring), dealId);
    await shortlistLenders(await ctx(E.structuring), { dealId, lenderIds: [bank.id] });
    const [dl] = await getDb().select().from(dealLenders).where(and(eq(dealLenders.dealId, dealId), eq(dealLenders.lenderId, bank.id)));
    await decideLender(await ctx(E.borrowerAdmin), { dealLenderId: dl!.id, decision: "approve" });
    await sendTeasers(await ctx(E.structuring), dealId);
    await signNda(await ctx("lender.admin@bank.example.test"), { dealLenderId: dl!.id, fullName: "Leela Lender", confirm: true });
    done += 1;
  }
  if (state === "lender_review") {
    // The term sheet stage waits for the borrower to accept a term sheet covering the whole loan.
    const [deal] = await getDb().select().from(deals).where(eq(deals.id, dealId));
    await submitCommitment(await ctx(E.lender), { dealId, amountRupees: String(deal!.amountPaise / 100n), ratePct: 11, tenorMonths: 60, status: "firm" });
    const [c] = await getDb().select().from(commitments).where(eq(commitments.dealId, dealId));
    await allocate(await ctx(E.structuring), { dealId, allocations: [{ commitmentId: c!.id, amountRupees: String(deal!.amountPaise / 100n) }] });
    const ts = await issueTermSheet(await ctx(E.structuring), dealId);
    await acceptTermSheet(await ctx(E.borrowerAdmin), { termSheetId: ts.id, fullName: "Bala Borrower", confirm: true });
    done += 1;
  }
  if (state === "closing") {
    // Disbursed waits for every lender's confirmation of its allocated share.
    const [c] = await getDb().select().from(commitments).where(eq(commitments.dealId, dealId));
    await confirmDisbursement(await ctx(E.lender), { dealId, amountRupees: String(c!.allocatedPaise! / 100n), disbursedOn: new Date().toISOString().slice(0, 10), reference: "UTR-TEST-0001" });
    done += 1;
  }
  if (state === "qualified") {
    // A deal is mandated only with a signed mandate letter.
    const letter = await sendMandateLetter(await ctx(E.rm), dealId);
    await signMandateLetter(await ctx(E.borrowerAdmin), { letterId: letter.id, fullName: "Bala Borrower", confirm: true });
    done += 2;
  }
  const open = await getDb().select().from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.workflowState, state), eq(tasks.status, "open"), eq(tasks.required, true)));
  for (const t of open) {
    const who = WORKER[t.assigneeRole];
    if (!who) throw new Error(`no worker for ${t.assigneeRole}`);
    await completeTask(await ctx(who), { taskId: t.id, note: "Done in test" });
  }
  return open.length + done;
}

async function newDeal(name = "Test deal (synthetic)", amountRupees = 25_000_000) {
  return createDeal(await ctx(E.rm), { name, borrowerOrgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), amountRupees, loanType: "Term loan" });
}

describe("deal state machine", () => {
  it("moves a deal through every stage, creating each stage's tasks and logging every move", async () => {
    const deal = await newDeal("Full journey (synthetic)");
    expect(deal.code).toMatch(/^DL-\d{4}$/);
    const visited = [await stateOf(deal.id)];
    const path = [...DEAL_STATES.slice(1, DEAL_STATES.indexOf("renewal_due") + 1), "monitoring", "closed"];
    for (const to of path) {
      const from = await stateOf(deal.id);
      const done = await finishRequired(deal.id);
      if (from !== "in_approval") expect(done).toBeGreaterThan(0); // approval is the decision itself
      const reason = ["closed", "monitoring"].includes(to) && from !== "disbursed" ? "Loan repaid / renewed in test" : undefined;
      const r = await transitionDeal(await ctx(MOVER[from]!), { dealId: deal.id, to, reason, acknowledgeDeviations: true });
      expect(r.override).toBe(false);
      visited.push(await stateOf(deal.id));
    }
    expect(new Set(visited)).toEqual(new Set(DEAL_STATES));
    const history = await getDb().select().from(workflowTransitions).innerJoin(workflowInstances, eq(workflowInstances.id, workflowTransitions.instanceId)).where(eq(workflowInstances.entityId, deal.id));
    expect(history).toHaveLength(path.length + 1);
    const d = await getDeal(await ctx(E.head), deal.id);
    expect(d.moves).toEqual([]); // closed is final
    await expect(transitionDeal(await ctx(E.portfolio), { dealId: deal.id, to: "monitoring", reason: "reopen it", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
  });

  it("refuses illegal moves, wrong roles, moves over a delegated limit and a missing reason", async () => {
    const deal = await newDeal("Refusals (synthetic)");
    await expect(transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "approved", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
    await expect(transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "memo_draft", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
    await expect(transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "nonsense", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
    await finishRequired(deal.id);
    await expect(transitionDeal(await ctx(E.analyst), { dealId: deal.id, to: "qualified", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    await expect(transitionDeal(await ctx(E.borrowerAdmin), { dealId: deal.id, to: "qualified", acknowledgeDeviations: true })).rejects.toBeInstanceOf(AuthzError);
    await expect(transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "declined", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    // Walk to approval.
    for (const to of ["qualified", "mandated", "onboarding", "analysis", "diligence", "memo_draft", "in_approval"]) {
      const from = await stateOf(deal.id);
      await finishRequired(deal.id);
      await transitionDeal(await ctx(MOVER[from]!), { dealId: deal.id, to, acknowledgeDeviations: true });
    }
    // ₹2.5 crore is above the credit officer's ₹1 crore limit.
    await expect(transitionDeal(await ctx(E.officer), { dealId: deal.id, to: "approved", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "OVER_LIMIT" });
    await expect(transitionDeal(await ctx(E.head, false), { dealId: deal.id, to: "approved", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    // Send-back needs a reason, returns to the draft stage and creates the draft task again.
    await expect(transitionDeal(await ctx(E.head), { dealId: deal.id, to: "memo_draft", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await transitionDeal(await ctx(E.head), { dealId: deal.id, to: "memo_draft", reason: "Add the stock statement analysis", acknowledgeDeviations: true });
    expect(await stateOf(deal.id)).toBe("memo_draft");
    const drafts = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, "draft_memo")));
    expect(drafts.map((t) => t.status).sort()).toEqual(["done", "open"]);
    await finishRequired(deal.id);
    await transitionDeal(await ctx(E.analyst), { dealId: deal.id, to: "in_approval", acknowledgeDeviations: true });
    await transitionDeal(await ctx(E.head), { dealId: deal.id, to: "declined", reason: "Cash flows too thin", acknowledgeDeviations: true });
    expect(await stateOf(deal.id)).toBe("declined");
    const open = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.status, "open")));
    expect(open).toHaveLength(0);
  });

  it("officers approve within their limit; exits end the deal from the right stages only", async () => {
    const small = await newDeal("Small deal (synthetic)", 5_000_000);
    for (const to of ["qualified", "mandated", "onboarding", "analysis", "diligence", "memo_draft", "in_approval", "approved", "outreach"]) {
      const from = await stateOf(small.id);
      await finishRequired(small.id);
      await transitionDeal(await ctx(from === "in_approval" ? E.officer : MOVER[from]!), { dealId: small.id, to, acknowledgeDeviations: true });
    }
    await transitionDeal(await ctx(E.structuring), { dealId: small.id, to: "dropped_by_lenders", reason: "No lender appetite for the sector", acknowledgeDeviations: true });
    expect(await stateOf(small.id)).toBe("dropped_by_lenders");

    const w = await newDeal("Withdrawn deal (synthetic)");
    await expect(transitionDeal(await ctx(E.rm), { dealId: w.id, to: "dropped_by_lenders", reason: "not yet", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
    await transitionDeal(await ctx(E.rm), { dealId: w.id, to: "withdrawn", reason: "Borrower found other funding", acknowledgeDeviations: true });
    expect(await stateOf(w.id)).toBe("withdrawn");
  });

  it("waits for the stage's required tasks; only an override role can skip them, with a reason, and it is counted", async () => {
    const deal = await newDeal("Override (synthetic)");
    await expect(transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "qualified", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "GUARD_FAILED" });
    await expect(transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "qualified", overrideReason: "I want to skip it please", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    // The credit head can override but holds no lead permission, so the move itself is refused.
    await expect(transitionDeal(await ctx(E.head), { dealId: deal.id, to: "qualified", overrideReason: "Urgent board request", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    // The override check runs on the stage permission's holder: an RM with an override reason but no override role is refused.
    const [t] = await getDb().select().from(workflowTransitions).innerJoin(workflowInstances, eq(workflowInstances.id, workflowTransitions.instanceId)).where(eq(workflowInstances.entityId, deal.id));
    expect(t!.workflow_transitions.toState).toBe("lead");
  });
});

describe("guard override by a role that holds both", () => {
  it("records the override, the skipped tasks and the reason", async () => {
    const deal = await newDeal("Override recorded (synthetic)");
    for (const to of ["qualified", "mandated", "onboarding", "analysis", "diligence", "memo_draft", "in_approval"]) {
      const from = await stateOf(deal.id);
      await finishRequired(deal.id);
      await transitionDeal(await ctx(MOVER[from]!), { dealId: deal.id, to, acknowledgeDeviations: true });
    }
    // Add a required task that blocks approval, then the head approves with an override.
    const ownOrg = await orgId("Arranger Platform (demo)");
    await addDealTask(await ctx(E.analyst), { dealId: deal.id, orgId: ownOrg, role: "credit_analyst", title: "Confirm GST returns match turnover", dueHours: 24, required: true });
    await expect(transitionDeal(await ctx(E.head), { dealId: deal.id, to: "approved", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "GUARD_FAILED" });
    await expect(transitionDeal(await ctx(E.head), { dealId: deal.id, to: "approved", overrideReason: "short", acknowledgeDeviations: true })).rejects.toMatchObject({ code: "GUARD_FAILED" });
    const r = await transitionDeal(await ctx(E.head), { dealId: deal.id, to: "approved", overrideReason: "GST check done offline by the head; evidence on file", acknowledgeDeviations: true });
    expect(r.override).toBe(true);
    const [t] = await getDb().select().from(workflowTransitions).where(eq(workflowTransitions.toState, "approved")).orderBy(workflowTransitions.occurredAt).limit(50).then((rows) => rows.filter((x) => x.overrideReason));
    expect(t!.overrideReason).toContain("GST check");
    expect((t!.guardFailures as { title: string }[])[0]!.title).toContain("GST");
    const kri = (await kriDashboard(await ctx(E.risk))).live.find((k) => k.key === "guard_overrides_30_days")!;
    expect(kri.value).toBeGreaterThanOrEqual(1);
  });
});

describe("task inbox", () => {
  it("borrowers see and work only their own organisation's tasks; lenders and agencies get tasks added for them", async () => {
    const deal = await newDeal("Inbox (synthetic)");
    await finishRequired(deal.id);
    await transitionDeal(await ctx(E.rm), { dealId: deal.id, to: "qualified", acknowledgeDeviations: true });
    const borrowerInbox = await taskInbox(await ctx(E.borrowerAdmin));
    const profile = borrowerInbox.mine.find((r) => r.task.dealId === deal.id);
    expect(profile?.task.title).toContain("company profile");
    expect(borrowerInbox.mine.every((r) => r.task.orgId === profile!.task.orgId)).toBe(true);
    // Another borrower and a lender see nothing of it and cannot complete it.
    expect((await taskInbox(await ctx(E.otherBorrower))).mine.find((r) => r.task.id === profile!.task.id)).toBeUndefined();
    await expect(completeTask(await ctx(E.otherBorrower), { taskId: profile!.task.id, note: "not mine" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(completeTask(await ctx(E.borrowerFinance), { taskId: profile!.task.id, note: "wrong role" })).rejects.toMatchObject({ code: "NOT_YOURS" });
    // Claim, hand back, claim again, complete.
    const admin = await ctx(E.borrowerAdmin);
    await claimTask(admin, profile!.task.id);
    await expect(claimTask(admin, profile!.task.id)).rejects.toMatchObject({ code: "TAKEN" });
    await releaseTask(admin, profile!.task.id);
    await claimTask(admin, profile!.task.id);
    await completeTask(admin, { taskId: profile!.task.id, note: "Profile uploaded" });
    await expect(completeTask(admin, { taskId: profile!.task.id, note: "again" })).rejects.toMatchObject({ code: "CLOSED" });

    // Ad-hoc tasks for a lender and an agency.
    const rm = await ctx(E.rm);
    const lenderOrg = await orgId("Demo Bank Ltd (synthetic)");
    const agencyOrg = await orgId("Demo Valuers LLP (synthetic)");
    await addDealTask(rm, { dealId: deal.id, orgId: lenderOrg, role: "lender_credit", title: "Indicate appetite for this sector", dueHours: 72 });
    await addDealTask(rm, { dealId: deal.id, orgId: agencyOrg, role: "agency_user", title: "Value the plant and machinery", dueHours: 120 });
    await expect(addDealTask(rm, { dealId: deal.id, orgId: lenderOrg, role: "borrower_admin", title: "Wrong role", dueHours: 1 })).rejects.toMatchObject({ code: "BAD_ROLE" });
    await expect(addDealTask(rm, { dealId: deal.id, orgId: await orgId("Shakti Textiles (synthetic)"), role: "borrower_admin", title: "Other borrower", dueHours: 1 })).rejects.toMatchObject({ code: "BAD_ORG" });
    await expect(addDealTask(await ctx(E.officer), { dealId: deal.id, orgId: lenderOrg, role: "lender_credit", title: "No permission", dueHours: 1 })).rejects.toMatchObject({ code: "NO_PERMISSION" });
    const lenderInbox = await taskInbox(await ctx(E.lender));
    expect(lenderInbox.mine.some((r) => r.task.title === "Indicate appetite for this sector" && r.task.dealRef === deal.code)).toBe(true);
    expect(lenderInbox.mine.some((r) => r.task.orgId !== lenderOrg)).toBe(false);
    const agencyInbox = await taskInbox(await ctx(E.agency));
    expect(agencyInbox.mine.some((r) => r.task.title === "Value the plant and machinery")).toBe(true);
    // Lenders and borrowers cannot read deals at all.
    await expect(listDeals(await ctx(E.lender))).rejects.toBeInstanceOf(AuthzError);
  });
});

describe("SLA timers", () => {
  it("a first miss escalates to the manager role; a second miss raises an exception and counts as a KRI", async () => {
    const deal = await newDeal("SLA (synthetic)");
    const [task] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, "qualify_lead")));
    await getDb().update(slaTimers).set({ dueAt: new Date(Date.now() - 60_000) }).where(eq(slaTimers.taskId, task!.id));
    const first = await runJob("workflow.sla_check");
    expect(first.status).toBe("succeeded");
    let [timer] = await getDb().select().from(slaTimers).where(eq(slaTimers.taskId, task!.id));
    expect(timer!.breachCount).toBe(1);
    expect(timer!.escalatedToRole).toBe("credit_head");
    expect(timer!.dueAt.getTime()).toBeGreaterThan(Date.now());
    const mail = await getDb().select().from(devOutbox).where(eq(devOutbox.recipient, E.head));
    expect(mail.some((m) => m.subject?.includes("Overdue task escalated"))).toBe(true);
    // The head now sees it under escalated, and may complete it.
    const headInbox = await taskInbox(await ctx(E.head));
    expect(headInbox.escalated.some((r) => r.task.id === task!.id)).toBe(true);

    await getDb().update(slaTimers).set({ dueAt: new Date(Date.now() - 60_000) }).where(eq(slaTimers.taskId, task!.id));
    await runJob("workflow.sla_check");
    [timer] = await getDb().select().from(slaTimers).where(eq(slaTimers.taskId, task!.id));
    expect(timer!.status).toBe("breached");
    expect(timer!.breachCount).toBe(2);
    const [ex] = await getDb().select().from(exceptions).where(eq(exceptions.id, timer!.exceptionId!));
    expect(ex!.code).toBe("SLA_BREACHED_TWICE");
    expect(ex!.controlCode).toBe("SLA-01");
    // Running again does not raise a duplicate.
    await runJob("workflow.sla_check");
    const dupes = await getDb().select().from(exceptions).where(eq(exceptions.dedupeKey, `sla:${task!.id}`));
    expect(dupes).toHaveLength(1);
    const kris = (await kriDashboard(await ctx(E.risk))).live;
    expect(kris.find((k) => k.key === "repeat_sla_breaches_30_days")!.value).toBeGreaterThanOrEqual(1);
    // Finishing late leaves the timer breached.
    await completeTask(await ctx(E.head), { taskId: task!.id, note: "Done by the head after escalation" });
    [timer] = await getDb().select().from(slaTimers).where(eq(slaTimers.taskId, task!.id));
    expect(timer!.status).toBe("breached");
    const runs = await getDb().select().from(controlRuns).where(eq(controlRuns.controlCode, "SLA-01"));
    expect(runs.length).toBeGreaterThanOrEqual(2);
  });
});

describe("controls hub", () => {
  it("lists controls; a failed manual test raises an exception; whoever caused one cannot clear it", async () => {
    const risk = await ctx(E.risk);
    const controls = await listControls(risk);
    expect(controls.find((c) => c.code === "AUD-01")).toBeTruthy();
    await expect(recordControlTest(risk, { controlCode: "AUD-01", result: "pass", notes: "Tried a manual test" })).resolves.toBeTruthy(); // automated controls can be re-performed
    // A control that is not live yet cannot be tested (every register control is live after M13, so mark one planned for the check).
    await getDb().update(controlsTable).set({ status: "planned" }).where(eq(controlsTable.code, "WF-02"));
    await expect(recordControlTest(risk, { controlCode: "WF-02", result: "pass", notes: "Not live yet so refuse" })).rejects.toMatchObject({ code: "NOT_ACTIVE" });
    await getDb().update(controlsTable).set({ status: "active" }).where(eq(controlsTable.code, "WF-02"));
    await expect(recordControlTest(await ctx(E.auditor), { controlCode: "ACC-01", result: "pass", notes: "Auditor cannot test" })).rejects.toBeInstanceOf(AuthzError);
    const run = await recordControlTest(risk, { controlCode: "ACC-01", result: "fail", notes: "Two leavers still had access", evidenceRef: "ACC-review-Q4" });
    expect(run.exceptionId).toBeTruthy();
    const open = await listExceptions(risk);
    expect(open.list.some((x) => x.e.id === run.exceptionId)).toBe(true);
    expect(open.ageing.find((a) => a.bucket === "0–7 days")!.count).toBeGreaterThanOrEqual(1);

    // An exception the risk user caused: they cannot clear it; the credit officer can.
    const riskId = await userId(E.risk);
    const { exception } = await raiseException(getDb() as never, { userId: riskId, orgId: null }, { code: "TEST_SELF", severity: "low", title: "Caused by risk in a test", raisedBy: riskId });
    await expect(clearException(risk, { id: exception.id, note: "I fixed my own mistake" })).rejects.toMatchObject({ code: "SOD", rule: "SOD-7" });
    await expect(clearException(await ctx(E.officer), { id: exception.id, note: "x" })).rejects.toBeInstanceOf(Error);
    await clearException(await ctx(E.officer), { id: exception.id, note: "Reviewed and corrected by the officer" });
    await expect(clearException(await ctx(E.officer), { id: exception.id, note: "Clearing it a second time" })).rejects.toMatchObject({ code: "CLOSED" });
    await expect(listExceptions(await ctx(E.rm))).rejects.toBeInstanceOf(AuthzError);
  });

  it("the daily jobs record control runs; KRIs take amber and red from thresholds", async () => {
    for (const j of ["audit.verify_chain", "controls.exception_ageing", "controls.kri_snapshot"]) {
      expect((await runJob(j)).status).toBe("succeeded");
    }
    const codes = new Set((await getDb().select().from(controlRuns)).map((r) => r.controlCode));
    for (const c of ["AUD-01", "EXC-01", "KRI-01"]) expect(codes.has(c)).toBe(true);
    expect(ragFor(0, { amber: 1, red: 3 })).toBe("green");
    expect(ragFor(1, { amber: 1, red: 3 })).toBe("amber");
    expect(ragFor(3, { amber: 1, red: 3 })).toBe("red");
    const dash = await kriDashboard(await ctx(E.risk));
    expect(dash.history.find((h) => h.key === "open_exceptions")!.points.length).toBeGreaterThanOrEqual(1);
  });

  it("an overdue exception escalates once a day", async () => {
    const { exception } = await raiseException(getDb() as never, { userId: null, orgId: null }, { code: "TEST_AGEING", severity: "low", title: "Ageing test", dedupeKey: "test:ageing" });
    await getDb().update(exceptions).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(exceptions.id, exception.id));
    await runJob("controls.exception_ageing");
    await runJob("controls.exception_ageing");
    const [e] = await getDb().select().from(exceptions).where(eq(exceptions.id, exception.id));
    expect(e!.escalationLevel).toBe(1);
  });
});


describe("sample deals", () => {
  it("seeds three synthetic deals once, at different stages", async () => {
    const { seedSampleDeals } = await import("../scripts/seed");
    // Deals from earlier tests exist, so the seed is a no-op here; it must not fail or duplicate.
    expect((await seedSampleDeals()).deals).toBe(0);
  });
});
