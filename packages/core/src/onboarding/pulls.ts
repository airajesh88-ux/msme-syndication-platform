import { and, eq, inArray, or } from "drizzle-orm";
import { MockBureauAdapter, MockGstAdapter, MockKycAdapter, type BureauAdapter, type GstAdapter, type KycAdapter } from "@msme/adapters";
import { writeAudit } from "@msme/audit";
import { borrowerProfiles, consentEvents, dataPulls, integrationCalls, persons, slaTimers, tasks, type Tx } from "@msme/db";
import { getFieldCrypto } from "../adapters";
import { act, actorOf, DomainError, logDenial, type RequestContext } from "../context";
import { activeConsentTx, CONSENT_PURPOSES, type ConsentPurpose } from "./consents";

let kyc: KycAdapter = new MockKycAdapter();
let gst: GstAdapter = new MockGstAdapter();
let bureau: BureauAdapter = new MockBureauAdapter();
export const kycAdapter = () => kyc;
export function setDataAdapters(a: { kyc?: KycAdapter; gst?: GstAdapter; bureau?: BureauAdapter }) {
  if (a.kyc) kyc = a.kyc;
  if (a.gst) gst = a.gst;
  if (a.bureau) bureau = a.bureau;
}

/**
 * The one gate for outside data (SPEC 5, 9): find a current consent for this organisation,
 * purpose and person, or refuse. The data_pulls row points at the consent, and a database
 * trigger checks it again.
 */
async function withConsent<T extends Record<string, unknown>>(
  ctx: RequestContext,
  tx: Tx,
  a: { orgId: string; purpose: ConsentPurpose; kind: string; personId?: string | null; dealId?: string | null; adapter: string },
  call: () => Promise<{ status: "succeeded" | "failed"; result: T }>,
) {
  const consent = await activeConsentTx(tx, a.orgId, a.purpose, a.personId);
  if (!consent) {
    await logDenial(ctx, "data.pull", "NO_CONSENT", `${a.kind} for ${a.orgId}`, "CON-01");
    throw new DomainError("NO_CONSENT", `There is no current consent for ${CONSENT_PURPOSES[a.purpose].label.toLowerCase()}${CONSENT_PURPOSES[a.purpose].scope === "person" ? " from this person" : ""}`);
  }
  const t0 = performance.now();
  const out = await call();
  const latencyMs = Math.round(performance.now() - t0);
  await tx.insert(integrationCalls).values({ adapter: a.adapter, operation: a.kind, status: out.status, latencyMs, consentId: consent.id, requestId: ctx.meta.requestId ?? null });
  const [pull] = await tx
    .insert(dataPulls)
    .values({ orgId: a.orgId, dealId: a.dealId ?? null, kind: a.kind, purpose: a.purpose, subjectPersonId: a.personId ?? null, consentId: consent.id, adapter: a.adapter, status: out.status, result: out.result, requestedBy: ctx.principal.userId })
    .returning();
  await tx.insert(consentEvents).values({ consentId: consent.id, orgId: a.orgId, event: "used", actorUserId: ctx.principal.userId, dataPullId: pull!.id });
  await writeAudit(tx, actorOf(ctx), { action: "data.pulled", entityType: "data_pull", entityId: pull!.id, after: { kind: a.kind, orgId: a.orgId, personId: a.personId ?? null, consentId: consent.id, status: out.status } });
  return { pull: pull!, result: out.result };
}

/** Completes the onboarding KYC task once the company and every promoter and director are verified. */
export async function completeKycTaskIfDone(tx: Tx, orgId: string, actorId: string) {
  const [profile] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, orgId));
  const people = await tx.select().from(persons).where(and(eq(persons.orgId, orgId), or(eq(persons.isPromoter, true), eq(persons.isDirector, true))));
  if (profile?.kybStatus !== "verified" || people.length === 0 || people.some((p) => p.kycStatus !== "verified")) return false;
  const done = await tx
    .update(tasks)
    .set({ status: "done", completedAt: new Date(), completedBy: actorId, completionNote: "Company and all promoters and directors verified" })
    .where(and(eq(tasks.orgId, orgId), eq(tasks.templateKey, "promoter_kyc"), eq(tasks.status, "open")))
    .returning({ id: tasks.id });
  if (done.length) await tx.update(slaTimers).set({ status: "met", updatedAt: new Date() }).where(and(inArray(slaTimers.taskId, done.map((d) => d.id)), eq(slaTimers.status, "running")));
  return true;
}

export async function runCompanyKyc(ctx: RequestContext, orgId: string, dealId?: string) {
  return act(ctx, "data.pull", {}, async (tx) => {
    const [p] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, orgId));
    if (!p?.panEnc) throw new DomainError("INCOMPLETE", "The borrower has not entered the company's PAN yet");
    const pan = await getFieldCrypto().decrypt(p.panEnc);
    const { result } = await withConsent(ctx, tx, { orgId, purpose: "kyc_verification", kind: "kyc_company", dealId, adapter: kyc.name }, async () => {
      const r = await kyc.verifyCompany({ legalName: p.legalName, pan, cin: p.cin, gstin: p.gstin });
      return { status: "succeeded", result: { ...r } };
    });
    await tx.update(borrowerProfiles).set({ kybStatus: result.status, kybCheckedAt: new Date(), updatedAt: new Date() }).where(eq(borrowerProfiles.id, p.id));
    await completeKycTaskIfDone(tx, orgId, ctx.principal.userId);
    return result;
  });
}

export async function runPersonKyc(ctx: RequestContext, personId: string, dealId?: string) {
  return act(ctx, "data.pull", {}, async (tx) => {
    const [p] = await tx.select().from(persons).where(eq(persons.id, personId));
    if (!p) throw new DomainError("NOT_FOUND", "Person not found");
    if (!p.panEnc) throw new DomainError("INCOMPLETE", "The borrower has not entered this person's PAN yet");
    const pan = await getFieldCrypto().decrypt(p.panEnc);
    // Promoter and director KYC is covered by the company's identity-check consent.
    const { result } = await withConsent(ctx, tx, { orgId: p.orgId, purpose: "kyc_verification", kind: "kyc_person", personId: p.id, dealId, adapter: kyc.name }, async () => {
      const r = await kyc.verifyPerson({ fullName: p.fullName, pan });
      return { status: "succeeded", result: { ...r } };
    });
    await tx.update(persons).set({ kycStatus: result.status, kycCheckedAt: new Date(), updatedAt: new Date() }).where(eq(persons.id, p.id));
    await completeKycTaskIfDone(tx, p.orgId, ctx.principal.userId);
    return result;
  });
}

export async function runGstPull(ctx: RequestContext, orgId: string, dealId?: string) {
  return act(ctx, "data.pull", {}, async (tx) => {
    const [p] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, orgId));
    if (!p?.gstin) throw new DomainError("INCOMPLETE", "The borrower has not entered a GSTIN yet");
    const { result } = await withConsent(ctx, tx, { orgId, purpose: "gst_pull", kind: "gst", dealId, adapter: gst.name }, async () => ({ status: "succeeded", result: { ...(await gst.turnover(p.gstin!)) } }));
    return result;
  });
}

/** A personal bureau check: needs that person's own consent, not the company's. */
export async function runBureauPull(ctx: RequestContext, personId: string, dealId?: string) {
  return act(ctx, "data.pull", {}, async (tx) => {
    const [p] = await tx.select().from(persons).where(eq(persons.id, personId));
    if (!p) throw new DomainError("NOT_FOUND", "Person not found");
    if (!p.panEnc) throw new DomainError("INCOMPLETE", "The borrower has not entered this person's PAN yet");
    const pan = await getFieldCrypto().decrypt(p.panEnc);
    const { result } = await withConsent(ctx, tx, { orgId: p.orgId, purpose: "bureau_pull", kind: "bureau", personId: p.id, dealId, adapter: bureau.name }, async () => ({ status: "succeeded", result: { ...(await bureau.score({ fullName: p.fullName, pan })) } }));
    return result;
  });
}
