import { hasPermissionInActiveOrg } from "@msme/authz";
import { randomInt } from "node:crypto";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import { deals, leads, organizations, payees, payouts, referralAgreements, referralPartners, SYSTEM_CONTEXT, withTenant, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { mockScreen } from "../monitoring/service";
import { notifyOrg } from "./notify";
import { referralAgreementText, sha256 } from "./documents";
import { getESign } from "../esign/service";

export async function mandateTerms(tx: Tx) {
  const v = await getEffectiveConfigTx(tx, "crm.mandate_terms");
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "crm.mandate_terms")!.initial) as { exclusivity_days: number; validity_days: number; default_referral_fee_bps: number };
}

const onboardSchema = z.object({
  orgId: z.string().uuid().optional(),
  newOrgName: z.string().trim().min(3).max(120).optional(),
  feeBps: z.coerce.number().int().min(0).max(500).optional(),
});

async function newCode(tx: Tx) {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let i = 0; i < 10; i++) {
    const code = `RP-${Array.from({ length: 5 }, () => A[randomInt(A.length)]).join("")}`;
    const [hit] = await tx.select({ id: referralPartners.id }).from(referralPartners).where(eq(referralPartners.code, code));
    if (!hit) return code;
  }
  throw new Error("Could not make a partner code");
}

/** Onboards a referral partner: partner code, fee and a referral agreement for the partner to accept. */
export async function onboardPartner(ctx: RequestContext, raw: z.input<typeof onboardSchema>) {
  const input = onboardSchema.parse(raw);
  if (!input.orgId && !input.newOrgName) throw new DomainError("INVALID", "Choose a partner organisation or name a new one");
  return act(ctx, "partner.manage", {}, async (tx) => {
    let org: typeof organizations.$inferSelect | undefined;
    if (input.orgId) {
      [org] = await tx.select().from(organizations).where(eq(organizations.id, input.orgId));
      if (!org || org.type !== "partner") throw new DomainError("BAD_ORG", "Choose a partner organisation");
    } else {
      const [dupe] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, input.newOrgName!));
      if (dupe) throw new DomainError("DUPLICATE", "An organisation with that name already exists");
      [org] = await tx.insert(organizations).values({ type: "partner", name: input.newOrgName!, isSynthetic: true, createdBy: ctx.principal.userId }).returning();
      await writeAudit(tx, actorOf(ctx), { action: "org.created", entityType: "organization", entityId: org!.id, after: { name: org!.name, type: "partner" } });
    }
    return createPartnerRecordTx(tx, ctx, org!, input.feeBps);
  });
}

/** The referral partner record and its agreement for an existing partner organisation (staff onboarding and approved self sign-ups). */
export async function createPartnerRecordTx(tx: Tx, ctx: RequestContext, org: { id: string; name: string }, feeBpsIn?: number) {
  const [existing] = await tx.select().from(referralPartners).where(eq(referralPartners.orgId, org.id));
  if (existing) throw new DomainError("DUPLICATE", "This organisation is already a referral partner");
  const feeBps = feeBpsIn ?? (await mandateTerms(tx)).default_referral_fee_bps;
  const code = await newCode(tx);
  const [partner] = await tx.insert(referralPartners).values({ orgId: org.id, code, feeBps, createdBy: ctx.principal.userId }).returning();
  const body = referralAgreementText({ partnerName: org.name, code, feeBps, issuedAt: new Date(), version: 1 });
  await tx.insert(referralAgreements).values({ partnerId: partner!.id, orgId: org.id, docVersion: 1, feeBps, body, sha256: sha256(body), createdBy: ctx.principal.userId });
  await writeAudit(tx, actorOf(ctx), { action: "partner.onboarded", entityType: "referral_partner", entityId: partner!.id, after: { orgId: org.id, code, feeBps } });
  await notifyOrg(tx, org.id, "Your referral agreement is ready", "Your referral agreement with the arranger is ready to review and accept in the partner portal.");
  return partner!;
}

export async function listPartners(ctx: RequestContext) {
  // Viewers (for example a C-level executive) see the list; only partner.manage holders change it.
  const perm = hasPermissionInActiveOrg(ctx.principal, "partner.manage") ? "partner.manage" : "partner.view";
  return read(ctx, perm, async (tx) => {
    const rows = await tx
      .select({
        partner: referralPartners,
        orgName: organizations.name,
        leadCount: sql<number>`(select count(*)::int from leads l where l.partner_id = ${referralPartners.id})`,
        converted: sql<number>`(select count(*)::int from leads l where l.partner_id = ${referralPartners.id} and l.status = 'converted')`,
      })
      .from(referralPartners)
      .innerJoin(organizations, eq(organizations.id, referralPartners.orgId))
      .orderBy(asc(organizations.name));
    const partnerOrgsWithout = await tx
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(and(eq(organizations.type, "partner"), eq(organizations.status, "active"), sql`not exists (select 1 from referral_partners p where p.org_id = ${organizations.id})`));
    return { rows, partnerOrgsWithout };
  });
}

export async function setPartnerStatus(ctx: RequestContext, partnerId: string, status: "active" | "suspended", reason: string) {
  if (reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Write a reason of at least 5 characters");
  return act(ctx, "partner.manage", {}, async (tx) => {
    const [p] = await tx.select().from(referralPartners).where(eq(referralPartners.id, partnerId)).for("update");
    if (!p) throw new DomainError("NOT_FOUND", "Partner not found");
    if (status === "active") {
      const [accepted] = await tx.select({ id: referralAgreements.id }).from(referralAgreements).where(and(eq(referralAgreements.partnerId, p.id), eq(referralAgreements.status, "accepted")));
      if (!accepted) throw new DomainError("NO_AGREEMENT", "The partner has not accepted its agreement yet");
    }
    await tx.update(referralPartners).set({ status, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(referralPartners.id, p.id));
    await writeAudit(tx, actorOf(ctx), { action: "partner.status_changed", entityType: "referral_partner", entityId: p.id, before: { status: p.status }, after: { status, reason } });
    return { ok: true };
  });
}

/** The partner portal's view: its code, agreement and own leads only (RLS). */
export async function partnerPortal(ctx: RequestContext) {
  return read(ctx, "lead.refer", async (tx) => {
    const [partner] = await tx.select().from(referralPartners).where(eq(referralPartners.orgId, ctx.principal.activeOrgId));
    if (!partner) return { partner: null, agreement: null, leads: [], payouts: [], earned: { pendingPaise: 0n, approvedPaise: 0n, paidPaise: 0n } };
    const [agreement] = await tx.select().from(referralAgreements).where(eq(referralAgreements.partnerId, partner.id)).orderBy(desc(referralAgreements.docVersion)).limit(1);
    const own = await tx
      .select({ id: leads.id, code: leads.code, companyName: leads.companyName, status: leads.status, requestedAmountPaise: leads.requestedAmountPaise, createdAt: leads.createdAt, sector: leads.sector })
      .from(leads)
      .orderBy(desc(leads.createdAt));
    // What the partner has earned and been paid (role review SALES-4). Payouts are the platform's
    // records, so they are read for this partner's own payee only.
    const earnings = await withTenant(SYSTEM_CONTEXT, (t) =>
      t
        .select({ id: payouts.id, dealCode: deals.code, grossPaise: payouts.grossPaise, tdsPaise: payouts.tdsPaise, netPaise: payouts.netPaise, status: payouts.status, createdAt: payouts.createdAt })
        .from(payouts)
        .innerJoin(payees, eq(payees.id, payouts.payeeId))
        .leftJoin(deals, eq(deals.id, payouts.dealId))
        .where(and(eq(payees.orgId, ctx.principal.activeOrgId), ne(payouts.status, "rejected")))
        .orderBy(desc(payouts.createdAt)),
    );
    const sum = (rows: typeof earnings) => rows.reduce((t, r) => t + r.netPaise, 0n);
    return {
      partner,
      agreement: agreement ?? null,
      leads: own,
      payouts: earnings,
      earned: { pendingPaise: sum(earnings.filter((e) => e.status === "pending_approval")), approvedPaise: sum(earnings.filter((e) => e.status === "approved")), paidPaise: sum(earnings.filter((e) => e.status === "exported")) },
    };
  });
}

export const PARTNER_STATUS_LABELS: Record<string, string> = {
  new: "Received",
  contacted: "In discussion",
  qualified: "Meets our criteria",
  converted: "Became a deal",
  rejected: "Not taken forward",
};

const acceptSchema = z.object({
  agreementId: z.string().uuid(),
  fullName: z.string().trim().min(3, "Type your full name").max(120),
  confirm: z.literal(true, { message: "Tick the box to confirm you accept the agreement" }),
});

/** The partner accepts its own agreement (mock e-sign: name, time, address and document hash recorded). */
export async function acceptPartnerAgreement(ctx: RequestContext, raw: z.input<typeof acceptSchema>) {
  const input = acceptSchema.parse(raw);
  return act(ctx, "partner.agreement.sign", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [a] = await tx.select().from(referralAgreements).where(eq(referralAgreements.id, input.agreementId)).for("update");
    if (!a || a.orgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Agreement not found");
    if (a.status !== "sent") throw new DomainError("CLOSED", a.status === "accepted" ? "This agreement is already accepted" : "This agreement has been replaced");
    if (sha256(a.body) !== a.sha256) throw new DomainError("TAMPERED", "The agreement text does not match its fingerprint; it cannot be accepted");
    const now = new Date();
    await tx
      .update(referralAgreements)
      .set({ status: "accepted", acceptedAt: now, acceptedBy: ctx.principal.userId, acceptedName: input.fullName, acceptedIp: ctx.meta.ip ?? null, updatedAt: now, updatedBy: ctx.principal.userId })
      .where(eq(referralAgreements.id, a.id));
    await tx.update(referralPartners).set({ status: "active", updatedAt: now, updatedBy: ctx.principal.userId }).where(and(eq(referralPartners.id, a.partnerId), eq(referralPartners.status, "pending_agreement")));
    const sig = await getESign().sign({ documentSha256: a.sha256, signerName: input.fullName, signerUserId: ctx.principal.userId, ip: ctx.meta.ip ?? null });
    await writeAudit(tx, actorOf(ctx), { action: "partner.agreement_accepted", entityType: "referral_agreement", entityId: a.id, after: { sha256: a.sha256, name: input.fullName, method: sig.method, signatureRef: sig.reference } });
    return { ok: true };
  });
}

// ---- Partner identity check and screening before payouts (role review CMP-5) ----

const partnerCheckSchema = z.object({ partnerId: z.string().uuid(), decision: z.enum(["verified", "failed"]), note: z.string().trim().min(10, "Describe what was checked, in at least 10 characters").max(2000) });

/**
 * Risk and compliance records the partner's identity check (registration and bank documents seen)
 * and the sanctions and PEP screening of its name. A possible match needs a fuller note to clear.
 */
export async function checkPartner(ctx: RequestContext, raw: z.input<typeof partnerCheckSchema>) {
  const input = partnerCheckSchema.parse(raw);
  return act(ctx, "screening.review", {}, async (tx) => {
    const [row] = await tx.select({ p: referralPartners, name: organizations.name }).from(referralPartners).innerJoin(organizations, eq(organizations.id, referralPartners.orgId)).where(eq(referralPartners.id, input.partnerId)).for("update", { of: referralPartners });
    if (!row) throw new DomainError("NOT_FOUND", "Partner not found");
    const matches = mockScreen(row.name);
    if (matches.length && input.decision === "verified" && input.note.length < 30) throw new DomainError("REASON_REQUIRED", "The name is a possible sanctions or PEP match; explain in at least 30 characters why it is cleared");
    await tx.update(referralPartners).set({ kycStatus: input.decision, kycCheckedBy: ctx.principal.userId, kycCheckedAt: new Date(), kycNote: input.note, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(referralPartners.id, row.p.id));
    await writeAudit(tx, actorOf(ctx), { action: "partner.checked", entityType: "referral_partner", entityId: row.p.id, before: { kycStatus: row.p.kycStatus }, after: { kycStatus: input.decision, screeningMatches: matches.length, note: input.note } });
    return { kycStatus: input.decision, screeningMatches: matches };
  });
}
