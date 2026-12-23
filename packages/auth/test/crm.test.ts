import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  acceptPartnerAgreement,
  addActivity,
  borrowerMandates,
  completeTask,
  convertLead,
  createDeal,
  createLead,
  getLead,
  listLeads,
  listPartners,
  onboardPartner,
  partnerPortal,
  referLead,
  rejectLead,
  saveQualification,
  sendMandateLetter,
  setPartnerStatus,
  signMandateLetter,
  takeLead,
  taskInbox,
  transitionDeal,
} from "@msme/core";
import { closeDb, getDb, leads, mandateLetters, memberships, organizations, tasks, workflowInstances } from "@msme/db";
import { ctxFor, orgId, userId } from "./helpers";

afterAll(() => closeDb());

const RM = "rm@arranger.example.test";
const PARTNER = "partner@ca.example.test";
const B_ADMIN = "owner@castings.example.test";
const B_FIN = "accounts@castings.example.test";
const OTHER_B = "owner@textiles.example.test";

const ALL_YES = { manufacturing: true, vintage: true, turnover: true, gst_filing: true, no_default: true, profitable: true, audited: true, collateral: false };
const LEAD = { companyName: "Kaveri Forgings (synthetic)", contactName: "Ravi Kumar", contactEmail: "ravi@kaveri.example.test", contactPhone: "9000000099", city: "Coimbatore", sector: "Castings and forgings", turnoverBand: "₹25–100 crore" as const, requestedAmountRupees: 30_000_000, purpose: "Press line" };

async function stateOf(dealId: string) {
  const [w] = await getDb().select().from(workflowInstances).where(eq(workflowInstances.entityId, dealId));
  return w!.state;
}

describe("referral partners", () => {
  it("a partner refers only after accepting its agreement, and sees only its own leads", async () => {
    const partner = await ctxFor(PARTNER);
    await expect(referLead(partner, { ...LEAD, consent: true })).rejects.toMatchObject({ code: "NOT_ACTIVE" });
    const portal = await partnerPortal(partner);
    expect(portal.partner!.code).toBe("RP-DEMO1");
    expect(portal.agreement!.status).toBe("sent");
    await expect(acceptPartnerAgreement(partner, { agreementId: portal.agreement!.id, fullName: "Pooja Partner", confirm: false as never })).rejects.toThrow();
    await acceptPartnerAgreement(partner, { agreementId: portal.agreement!.id, fullName: "Pooja Partner", confirm: true });
    await expect(acceptPartnerAgreement(partner, { agreementId: portal.agreement!.id, fullName: "Pooja Partner", confirm: true })).rejects.toMatchObject({ code: "CLOSED" });
    await expect(referLead(partner, { ...LEAD })).rejects.toMatchObject({ code: "CONSENT" });
    const lead = await referLead(partner, { ...LEAD, consent: true });
    expect(lead.code).toMatch(/^LD-\d{4}$/);

    // An RM's direct lead and another partner's lead stay invisible to this partner.
    await createLead(await ctxFor(RM), { ...LEAD, companyName: "Direct lead (synthetic)" });
    const other = await onboardPartner(await ctxFor(RM), { newOrgName: "Machinery Dealers Co (synthetic)", feeBps: 30 });
    await getDb().insert(leads).values({ code: "LD-X9999", companyName: "Other partner's lead", contactName: "X", sector: "Textiles", turnoverBand: "₹5–25 crore", requestedAmountPaise: 100_000_000n, source: "partner", partnerId: other.id, partnerOrgId: other.orgId });
    const mine = (await partnerPortal(partner)).leads;
    expect(mine.map((l) => l.companyName)).toEqual(["Kaveri Forgings (synthetic)"]);
    await expect(listLeads(partner)).rejects.toBeInstanceOf(AuthzError);
    await expect(getLead(partner, lead.id)).rejects.toBeInstanceOf(AuthzError);
    await expect(onboardPartner(partner, { newOrgName: "Self-made partner" })).rejects.toBeInstanceOf(AuthzError);
    // A partner without an accepted agreement cannot be switched on by staff.
    await expect(setPartnerStatus(await ctxFor(RM), other.id, "active", "Testing activation")).rejects.toMatchObject({ code: "NO_AGREEMENT" });
    const list = await listPartners(await ctxFor(RM));
    expect(list.rows.find((r) => r.partner.code === "RP-DEMO1")!.leadCount).toBe(1);
  });
});

describe("lead to mandated deal", () => {
  it("works end to end: take, activity, checklist, convert, mandate letter, borrower e-sign, move to Mandated", async () => {
    const rm = await ctxFor(RM);
    const [lead] = await getDb().select().from(leads).where(eq(leads.companyName, "Kaveri Forgings (synthetic)"));
    // Partner leads wait for an RM to take them.
    await expect(addActivity(rm, { leadId: lead!.id, kind: "call", summary: "First call" })).rejects.toMatchObject({ code: "NOT_OWNER" });
    await takeLead(rm, lead!.id);
    await expect(takeLead(rm, lead!.id)).rejects.toMatchObject({ code: "TAKEN" });
    await addActivity(rm, { leadId: lead!.id, kind: "call", summary: "Discussed the press line and timing" });
    await addActivity(rm, { leadId: lead!.id, kind: "note", summary: "Promoter seems keen on speed over price", isPrivate: true });
    const view = await getLead(rm, lead!.id);
    expect(view.phone).toBe("9000000099");
    expect(view.lead.contactPhoneEnc).not.toContain("9000000099");
    expect(view.activities).toHaveLength(2);
    expect(view.lead.status).toBe("contacted");

    // A second RM sees the shared call but not the private note.
    const admin2 = await userId("admin2@arranger.example.test");
    await getDb().insert(memberships).values({ orgId: await orgId("Arranger Platform (demo)"), userId: admin2, roleKey: "relationship_manager" }).onConflictDoNothing();
    const other = await getLead(await ctxFor("admin2@arranger.example.test"), lead!.id);
    expect(other.activities.map((a) => a.a.kind)).toEqual(["call"]);
    await expect(addActivity(await ctxFor("admin2@arranger.example.test"), { leadId: lead!.id, kind: "note", summary: "Not my lead" })).rejects.toMatchObject({ code: "NOT_OWNER" });

    // Checklist from credit policy: a missing required item fails it; converting before qualifying is refused.
    const fail = await saveQualification(rm, { leadId: lead!.id, answers: { ...ALL_YES, profitable: false } });
    expect(fail.passed).toBe(false);
    expect(fail.failures[0]).toContain("operating profit");
    await expect(convertLead(rm, { leadId: lead!.id, borrowerOrgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), dealName: "Press line", loanType: "Machinery finance" })).rejects.toMatchObject({ code: "NOT_QUALIFIED" });
    const pass = await saveQualification(rm, { leadId: lead!.id, answers: ALL_YES, note: "All checks verified on the call" });
    expect(pass).toEqual({ passed: true, failures: [] });

    const deal = await convertLead(rm, { leadId: lead!.id, borrowerOrgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), dealName: "Press line", loanType: "Machinery finance" });
    expect(await stateOf(deal.id)).toBe("qualified");
    const [converted] = await getDb().select().from(leads).where(eq(leads.id, lead!.id));
    expect(converted!.status).toBe("converted");
    expect(converted!.dealId).toBe(deal.id);
    expect((await partnerPortal(await ctxFor(PARTNER))).leads[0]!.status).toBe("converted");

    // The deal cannot be mandated without a signed letter.
    await expect(transitionDeal(rm, { dealId: deal.id, to: "mandated" })).rejects.toMatchObject({ code: "MANDATE_NOT_SIGNED" });
    const v1 = await sendMandateLetter(rm, deal.id);
    expect(v1.body).toContain("Press line");
    expect(v1.feePaise).toBe(30_000_000n); // 1% of ₹3 crore = ₹3 lakh
    const v2 = await sendMandateLetter(rm, deal.id);
    expect(v2.docVersion).toBe(2);
    const [old] = await getDb().select().from(mandateLetters).where(eq(mandateLetters.id, v1.id));
    expect(old!.status).toBe("cancelled");
    const signTasks = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, "sign_mandate")));
    expect(signTasks.map((t) => t.status).sort()).toEqual(["cancelled", "open"]);
    const agree = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, "agree_mandate")));
    expect(agree[0]!.status).toBe("done");

    // Only the borrower's admin, with a fresh second factor, can sign; other borrowers cannot see it.
    const bInbox = await taskInbox(await ctxFor(B_ADMIN));
    expect(bInbox.mine.find((r) => r.task.templateKey === "sign_mandate" && r.task.dealId === deal.id)?.task.href).toBe("/borrower/mandates");
    const signTask = bInbox.mine.find((r) => r.task.templateKey === "sign_mandate" && r.task.dealId === deal.id)!.task;
    await expect(completeTask(await ctxFor(B_ADMIN), { taskId: signTask.id, note: "Just marking it" })).rejects.toMatchObject({ code: "ACTION_NEEDED" });
    await expect(signMandateLetter(await ctxFor(B_FIN), { letterId: v2.id, fullName: "Fatima Finance", confirm: true })).rejects.toMatchObject({ code: "NOT_SIGNATORY" });
    await expect(signMandateLetter(await ctxFor(B_ADMIN, { mfa: false }), { letterId: v2.id, fullName: "Bala Borrower", confirm: true })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(signMandateLetter(await ctxFor(OTHER_B), { letterId: v2.id, fullName: "Tara", confirm: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await borrowerMandates(await ctxFor(OTHER_B))).find((m) => m.letter.id === v2.id)).toBeUndefined();
    await expect(signMandateLetter(await ctxFor(B_ADMIN), { letterId: v1.id, fullName: "Bala Borrower", confirm: true })).rejects.toMatchObject({ code: "CLOSED" });
    await signMandateLetter(await ctxFor(B_ADMIN), { letterId: v2.id, fullName: "Bala Borrower", confirm: true });
    const [signed] = await getDb().select().from(mandateLetters).where(eq(mandateLetters.id, v2.id));
    expect(signed!.signMethod).toBe("mock_esign");
    expect(signed!.signedName).toBe("Bala Borrower");
    await expect(sendMandateLetter(rm, deal.id)).rejects.toMatchObject({ code: "ALREADY_SIGNED" });

    // The borrower's profile task is the last thing the stage waits for.
    await expect(transitionDeal(rm, { dealId: deal.id, to: "mandated" })).rejects.toMatchObject({ code: "GUARD_FAILED" });
    const [profile] = await getDb().select().from(tasks).where(and(eq(tasks.dealId, deal.id), eq(tasks.templateKey, "share_company_profile")));
    await completeTask(await ctxFor(B_ADMIN), { taskId: profile!.id, note: "Profile shared" });
    await transitionDeal(rm, { dealId: deal.id, to: "mandated" });
    expect(await stateOf(deal.id)).toBe("mandated");
  });

  it("converts into a new borrower organisation; mandate letters only at Qualified; rejection", async () => {
    const rm = await ctxFor(RM);
    const lead = await createLead(rm, { ...LEAD, companyName: "New Borrower Lead (synthetic)" });
    await saveQualification(rm, { leadId: lead.id, answers: ALL_YES });
    const deal = await convertLead(rm, { leadId: lead.id, newBorrowerName: "Nova Precision Tools (synthetic)", dealName: "Tooling", loanType: "Term loan" });
    const [org] = await getDb().select().from(organizations).where(eq(organizations.name, "Nova Precision Tools (synthetic)"));
    expect(org!.type).toBe("borrower");
    expect(org!.isSynthetic).toBe(true);
    expect(deal.borrowerOrgId).toBe(org!.id);

    const early = await createDeal(rm, { name: "Lead stage deal", borrowerOrgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), amountRupees: 20_000_000, loanType: "Term loan" });
    await expect(sendMandateLetter(rm, early.id)).rejects.toMatchObject({ code: "WRONG_STAGE" });

    const letter = await sendMandateLetter(rm, deal.id);
    expect(letter.borrowerOrgId).toBe(org!.id);

    const dud = await createLead(rm, { ...LEAD, companyName: "Trading Co (synthetic)", sector: "Trading" });
    const q = await saveQualification(rm, { leadId: dud.id, answers: ALL_YES });
    expect(q.passed).toBe(false);
    expect(q.failures.some((f) => f.startsWith("Sector"))).toBe(true);
    await expect(rejectLead(rm, { leadId: dud.id, reason: "no" })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await rejectLead(rm, { leadId: dud.id, reason: "Trading business, outside policy" });
    await expect(addActivity(rm, { leadId: dud.id, kind: "note", summary: "after close" })).rejects.toMatchObject({ code: "CLOSED" });
  });

  it("a borrower admin cannot sign a letter whose text was changed after sending", async () => {
    const rm = await ctxFor(RM);
    const lead = await createLead(rm, { ...LEAD, companyName: "Tamper Test (synthetic)" });
    await saveQualification(rm, { leadId: lead.id, answers: ALL_YES });
    const deal = await convertLead(rm, { leadId: lead.id, borrowerOrgId: await orgId("Precision Castings Pvt Ltd (synthetic)"), dealName: "Tamper", loanType: "Term loan" });
    const letter = await sendMandateLetter(rm, deal.id);
    await getDb().update(mandateLetters).set({ body: letter.body.replace("Indian law applies.", "Another law applies.") }).where(eq(mandateLetters.id, letter.id));
    await expect(signMandateLetter(await ctxFor(B_ADMIN), { letterId: letter.id, fullName: "Bala Borrower", confirm: true })).rejects.toMatchObject({ code: "TAMPERED" });
  });
});
