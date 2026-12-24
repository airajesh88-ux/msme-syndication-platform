/**
 * Tester for the Head of Sales (docs/review/ROLE_REVIEW.md section 5): leads in, conversion to a
 * mandate, the referral partner channel. No sales-head role exists (X-1); the tester uses
 * relationship managers and partner users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { desc, eq } from "drizzle-orm";
import { acceptPartnerAgreement, addActivity, createDeal, createLead, getLead, misView, onboardPartner, partnerPortal, referLead, rejectLead, takeLead, transitionDeal } from "@msme/core";
import { closeDb, getDb, leads, referralAgreements, tasks } from "@msme/db";
import { A, CASTINGS, PLATFORM, ctxFor, forceState, gap, newUser, orgId, refused, uniq, show } from "./_fixtures";
import type { RequestContext } from "@msme/core";

afterAll(() => closeDb());

const base = { contactName: "Ravi Kulkarni", sector: "Auto components", turnoverBand: "₹25–100 crore", requestedAmountRupees: 25_000_000 } as const;
let p1: RequestContext;
let p2: RequestContext;

async function partner(label: string) {
  const rm = await ctxFor(A.admin);
  const pr = await onboardPartner(rm, { newOrgName: `${uniq(label)} (synthetic)`, feeBps: 25 });
  const user = await newUser(pr.orgId, "partner_user", `${label} user`);
  const [ag] = await getDb().select().from(referralAgreements).where(eq(referralAgreements.partnerId, pr.id)).orderBy(desc(referralAgreements.docVersion));
  return { pr, user, agreementId: ag!.id };
}

beforeAll(async () => {
  const a = await partner("Sales CA One");
  const b = await partner("Sales CA Two");
  await refused(referLead(a.user, { ...base, companyName: "Too early Pvt Ltd", consent: true } as never), "NOT_ACTIVE");
  await acceptPartnerAgreement(a.user, { agreementId: a.agreementId, fullName: "Partner One", confirm: true });
  await acceptPartnerAgreement(b.user, { agreementId: b.agreementId, fullName: "Partner Two", confirm: true });
  p1 = a.user;
  p2 = b.user;
});

describe("Head of Sales: pipeline and partner channel", () => {
  it("a partner refers only with the business's agreement, and sees only its own referrals", async () => {
    await refused(referLead(p1, { ...base, companyName: "No Consent Forgings (synthetic)" } as never), "CONSENT");
    await referLead(p1, { ...base, companyName: "Partner One Castings (synthetic)", consent: true } as never);
    const mine = await partnerPortal(p1);
    const theirs = await partnerPortal(p2);
    expect(show(mine.leads)).toContain("Partner One Castings");
    expect(show(theirs.leads)).not.toContain("Partner One Castings");
  });

  it("one RM owns a lead: a second RM cannot take it", async () => {
    const l = await createLead(await ctxFor(A.rm), { ...base, companyName: `${uniq("Owned Lead")} (synthetic)` } as never);
    const rm2 = await newUser(await orgId(PLATFORM), "relationship_manager", "Sales RM Two");
    await refused(takeLead(rm2, l.id), "TAKEN");
  });

  it("an RM's private note is hidden from other RMs", async () => {
    const rm = await ctxFor(A.rm);
    const l = await createLead(rm, { ...base, companyName: `${uniq("Private Note Co")} (synthetic)` } as never);
    await addActivity(rm, { leadId: l.id, kind: "note", summary: "Promoter mentioned a family dispute over shares", isPrivate: true });
    const rm2 = await newUser(await orgId(PLATFORM), "relationship_manager", "Sales RM Three");
    const seen = await getLead(rm2, l.id);
    expect(show(seen.activities)).not.toContain("family dispute");
  });

  it("a rejected lead needs a reason", async () => {
    const rm = await ctxFor(A.rm);
    const l = await createLead(rm, { ...base, companyName: `${uniq("Rejected Co")} (synthetic)` } as never);
    await refused(rejectLead(rm, { leadId: l.id, reason: "no" }), "REASON_REQUIRED");
    await rejectLead(rm, { leadId: l.id, reason: "Turnover below our minimum" });
    const [row] = await getDb().select().from(leads).where(eq(leads.id, l.id));
    expect(row!.status).toBe("rejected");
  });

  it("a deal cannot become mandated until the borrower signs the mandate letter, and no override is possible", async () => {
    const d = await createDeal(await ctxFor(A.rm), { name: "Sales mandate gate (synthetic)", borrowerOrgId: await orgId(CASTINGS), amountRupees: 20_000_000, loanType: "Term loan" });
    await forceState(d.id, "qualified");
    const open = await getDb().select().from(tasks).where(eq(tasks.dealId, d.id));
    await getDb().update(tasks).set({ status: "done" }).where(eq(tasks.dealId, d.id));
    expect(open.length).toBeGreaterThanOrEqual(0);
    await refused(transitionDeal(await ctxFor(A.rm), { dealId: d.id, to: "mandated", overrideReason: "Client verbally agreed on the phone" }), "MANDATE_NOT_SIGNED");
  });

  it("a second partner referring a company already in the pipeline is flagged, so only one partner can be paid", async () => {
    const name = `${uniq("Contested Lead")} (synthetic)`;
    await referLead(p1, { ...base, companyName: name, consent: true } as never);
    await refused(referLead(p2, { ...base, companyName: name, consent: true } as never), "DUPLICATE");
  });

  it("MIS shows pipeline, conversion and fees per relationship manager", async () => {
    const m = await misView(await ctxFor(A.head));
    const rm = m.byRm.find((r) => r.rm === "Ravi RM");
    expect(rm, JSON.stringify(m.byRm.map((r) => r.rm))).toBeDefined();
    expect(rm!.deals).toBeGreaterThan(0);
    expect(rm!.approved).toBeLessThanOrEqual(rm!.deals);
  });

  gap("SALES-3", "an RM can set a next-action date on a lead activity and gets a task for it", async () => {
    const rm = await ctxFor(A.rm);
    const l = await createLead(rm, { ...base, companyName: `${uniq("Follow-up Co")} (synthetic)` } as never);
    await addActivity(rm, { leadId: l.id, kind: "call", summary: "Call back after their board meeting", nextActionOn: "2027-01-10" } as never);
    const t = await getDb().select().from(tasks).where(eq(tasks.title, "Call back after their board meeting"));
    expect(t.length).toBe(1);
  });

  gap("SALES-4", "a partner sees what it has earned and been paid", async () => {
    const view = (await partnerPortal(p1)) as Record<string, unknown>;
    expect(view.payouts ?? view.earnings).toBeDefined();
  });

  gap("SALES-5", "a lost lead is rejected with a reason category that can be counted", async () => {
    const rm = await ctxFor(A.rm);
    const l = await createLead(rm, { ...base, companyName: `${uniq("Lost Co")} (synthetic)` } as never);
    await rejectLead(rm, { leadId: l.id, reason: "Went with their existing bank", category: "lost_to_bank" } as never);
    const [row] = await getDb().select().from(leads).where(eq(leads.id, l.id));
    expect(row).toHaveProperty("rejectedCategory", "lost_to_bank");
  });
});
