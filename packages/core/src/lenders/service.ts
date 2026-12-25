import { randomInt } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isValidPan } from "@msme/adapters";
import { writeAudit } from "@msme/audit";
import { authUser, changeRequests, dealRoomGrants, deals, integrationCalls, lenderAgreements, lenderProfileVersions, lenders, lenderSignatories, organizations, type Tx } from "@msme/db";
import { getFieldCrypto } from "../adapters";
import { createChangeRequestTx, registerChangeType } from "../change-requests";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { notifyRole } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";
import { sha256 } from "../crm/documents";
import { kycAdapter } from "../onboarding/pulls";
import { lenderAgreementText } from "./documents";
import { diffProfiles, lenderProfileSchema, PROFILE_TEMPLATE, type LenderProfile } from "./profile-schema";
import { getESign } from "../esign/service";

export const LENDER_TYPES = { bank: "Bank", nbfc: "NBFC", aif: "Alternative investment fund", family_office: "Family office", other: "Other" } as const;
export type LenderType = keyof typeof LENDER_TYPES;
export const LENDER_STATUS_LABELS: Record<string, string> = {
  pending_kyc: "Waiting for entity and signatory checks",
  pending_agreement: "Waiting for the signed agreement",
  active: "Active",
  suspended: "Suspended",
};

export async function lenderTerms(tx: Tx) {
  const v = await getEffectiveConfigTx(tx, "lenders.agreement_terms");
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "lenders.agreement_terms")!.initial) as { default_fee_bps: number; non_circumvention_months: number; grant_days: number };
}
export async function profileTemplate(tx: Tx): Promise<LenderProfile> {
  const v = await getEffectiveConfigTx(tx, "lenders.profile_template");
  return (v?.value as LenderProfile | undefined) ?? PROFILE_TEMPLATE;
}

async function encPan(value?: string) {
  if (!value) return {};
  const c = getFieldCrypto();
  return { panEnc: await c.encrypt(value), panHash: c.lookupHash(value), panLast4: value.slice(-4) };
}
const pan = z.string().trim().toUpperCase().refine(isValidPan, "PAN must look like ABCDE1234F");

async function newCode(tx: Tx) {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let i = 0; i < 10; i++) {
    const code = `LN-${Array.from({ length: 5 }, () => A[randomInt(A.length)]).join("")}`;
    const [hit] = await tx.select({ id: lenders.id }).from(lenders).where(eq(lenders.code, code));
    if (!hit) return code;
  }
  throw new Error("Could not make a lender code");
}

// ---------------------------------------------------------------- staff side

const onboardSchema = z.object({
  orgId: z.string().uuid().optional(),
  newOrgName: z.string().trim().min(3).max(120).optional(),
  lenderType: z.enum(Object.keys(LENDER_TYPES) as [LenderType, ...LenderType[]]),
  feeBps: z.coerce.number().int().min(0).max(500).optional(),
});

/** Staff start a lender's onboarding: lender code, type and fee. The lender fills in the rest. */
export async function onboardLender(ctx: RequestContext, raw: z.input<typeof onboardSchema>) {
  const input = onboardSchema.parse(raw);
  if (!input.orgId && !input.newOrgName) throw new DomainError("INVALID", "Choose a lender organisation or name a new one");
  return act(ctx, "lender.manage", {}, async (tx) => {
    let org: typeof organizations.$inferSelect | undefined;
    if (input.orgId) {
      [org] = await tx.select().from(organizations).where(eq(organizations.id, input.orgId));
      if (!org || org.type !== "lender") throw new DomainError("BAD_ORG", "Choose a lender organisation");
    } else {
      const [dupe] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, input.newOrgName!));
      if (dupe) throw new DomainError("DUPLICATE", "An organisation with that name already exists");
      [org] = await tx.insert(organizations).values({ type: "lender", name: input.newOrgName!, isSynthetic: true, createdBy: ctx.principal.userId }).returning();
      await writeAudit(tx, actorOf(ctx), { action: "org.created", entityType: "organization", entityId: org!.id, after: { name: org!.name, type: "lender" } });
    }
    return createLenderRecordTx(tx, ctx, org!, input.lenderType, input.feeBps);
  });
}

/** The lender record for an existing lender organisation (staff onboarding and approved self sign-ups). */
export async function createLenderRecordTx(tx: Tx, ctx: RequestContext, org: { id: string; name: string }, lenderType: LenderType, feeBpsIn?: number) {
  const [existing] = await tx.select({ id: lenders.id }).from(lenders).where(eq(lenders.orgId, org.id));
  if (existing) throw new DomainError("DUPLICATE", "This organisation is already onboarded as a lender");
  const feeBps = feeBpsIn ?? (await lenderTerms(tx)).default_fee_bps;
  const [lender] = await tx.insert(lenders).values({ orgId: org.id, code: await newCode(tx), lenderType, feeBps, legalName: org.name, createdBy: ctx.principal.userId }).returning();
  await writeAudit(tx, actorOf(ctx), { action: "lender.onboarded", entityType: "lender", entityId: lender!.id, after: { orgId: org.id, code: lender!.code, lenderType, feeBps } });
  await notifyOrg(tx, org.id, "Complete your lender onboarding", "Please add your entity details and authorised signatories in the lender portal so we can verify them and send your agreement.", "lender_admin");
  return lender!;
}

export async function listLenders(ctx: RequestContext) {
  return read(ctx, "lender.view", async (tx) => {
    const rows = await tx
      .select({
        lender: lenders,
        orgName: organizations.name,
        activeVersion: sql<number | null>`(select v.version_no from lender_profile_versions v where v.lender_id = ${lenders.id} and v.status = 'active')`,
        pendingVersion: sql<number | null>`(select v.version_no from lender_profile_versions v where v.lender_id = ${lenders.id} and v.status = 'pending')`,
      })
      .from(lenders)
      .innerJoin(organizations, eq(organizations.id, lenders.orgId))
      .orderBy(asc(organizations.name));
    const lenderOrgsWithout = await tx
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(and(eq(organizations.type, "lender"), eq(organizations.status, "active"), sql`not exists (select 1 from lenders l where l.org_id = ${organizations.id})`));
    return { rows, lenderOrgsWithout };
  });
}

async function lenderBundle(tx: Tx, lenderId: string) {
  const [l] = await tx.select({ lender: lenders, orgName: organizations.name }).from(lenders).innerJoin(organizations, eq(organizations.id, lenders.orgId)).where(eq(lenders.id, lenderId));
  if (!l) return null;
  const signatories = await tx.select().from(lenderSignatories).where(and(eq(lenderSignatories.lenderId, lenderId), eq(lenderSignatories.status, "active"))).orderBy(asc(lenderSignatories.createdAt));
  const agreements = await tx.select().from(lenderAgreements).where(eq(lenderAgreements.lenderId, lenderId)).orderBy(desc(lenderAgreements.docVersion));
  const versions = await tx.select().from(lenderProfileVersions).where(eq(lenderProfileVersions.lenderId, lenderId)).orderBy(desc(lenderProfileVersions.versionNo));
  const active = versions.find((v) => v.status === "active") ?? null;
  const pending = versions.find((v) => v.status === "pending") ?? null;
  const pendingDiff = pending ? diffProfiles(active?.profile ?? {}, pending.profile) : [];
  return { ...l, signatories: signatories.map(({ panEnc: _p, panHash: _h, ...s }) => s), agreements, versions, active, pending, pendingDiff };
}

export async function getLender(ctx: RequestContext, lenderId: string) {
  return read(ctx, "lender.view", async (tx) => {
    const b = await lenderBundle(tx, lenderId);
    if (!b) throw new DomainError("NOT_FOUND", "Lender not found");
    const grants = await tx
      .select({ grant: dealRoomGrants, dealCode: deals.code, dealName: deals.name })
      .from(dealRoomGrants)
      .innerJoin(deals, eq(deals.id, dealRoomGrants.dealId))
      .where(eq(dealRoomGrants.lenderOrgId, b.lender.orgId))
      .orderBy(desc(dealRoomGrants.createdAt));
    return { ...b, grants };
  });
}

/** Entity check through the KYC adapter. Lenders give this check as part of onboarding. */
export async function runLenderKyb(ctx: RequestContext, lenderId: string) {
  return act(ctx, "lender.manage", {}, async (tx) => {
    const [l] = await tx.select().from(lenders).where(eq(lenders.id, lenderId)).for("update");
    if (!l) throw new DomainError("NOT_FOUND", "Lender not found");
    if (!l.panEnc || !l.legalName) throw new DomainError("INCOMPLETE", "The lender has not entered its legal name and PAN yet");
    const panValue = await getFieldCrypto().decrypt(l.panEnc);
    const kyc = kycAdapter();
    const t0 = performance.now();
    const r = await kyc.verifyCompany({ legalName: l.legalName, pan: panValue });
    await tx.insert(integrationCalls).values({ adapter: kyc.name, operation: "kyb_lender", status: "succeeded", latencyMs: Math.round(performance.now() - t0), requestId: ctx.meta.requestId ?? null });
    await tx.update(lenders).set({ kybStatus: r.status, kybCheckedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(lenders.id, l.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.kyb_checked", entityType: "lender", entityId: l.id, after: { status: r.status, reason: r.reason ?? null } });
    return r;
  });
}

export async function runSignatoryKyc(ctx: RequestContext, signatoryId: string) {
  return act(ctx, "lender.manage", {}, async (tx) => {
    const [s] = await tx.select().from(lenderSignatories).where(eq(lenderSignatories.id, signatoryId)).for("update");
    if (!s || s.status !== "active") throw new DomainError("NOT_FOUND", "Signatory not found");
    if (!s.panEnc) throw new DomainError("INCOMPLETE", "The lender has not entered this signatory's PAN yet");
    const kyc = kycAdapter();
    const t0 = performance.now();
    const r = await kyc.verifyPerson({ fullName: s.fullName, pan: await getFieldCrypto().decrypt(s.panEnc) });
    await tx.insert(integrationCalls).values({ adapter: kyc.name, operation: "kyc_lender_signatory", status: "succeeded", latencyMs: Math.round(performance.now() - t0), requestId: ctx.meta.requestId ?? null });
    await tx.update(lenderSignatories).set({ kycStatus: r.status, kycCheckedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(lenderSignatories.id, s.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.signatory_checked", entityType: "lender_signatory", entityId: s.id, after: { status: r.status } });
    return r;
  });
}

/** Sends the agreement once the entity and at least one signatory are verified. A new version supersedes an unsigned one. */
export async function issueLenderAgreement(ctx: RequestContext, lenderId: string) {
  return act(ctx, "lender.manage", {}, async (tx) => {
    const [l] = await tx.select({ lender: lenders, orgName: organizations.name }).from(lenders).innerJoin(organizations, eq(organizations.id, lenders.orgId)).where(eq(lenders.id, lenderId)).for("update", { of: lenders });
    if (!l) throw new DomainError("NOT_FOUND", "Lender not found");
    if (l.lender.kybStatus !== "verified") throw new DomainError("NOT_VERIFIED", "Verify the lender's entity first");
    const [signer] = await tx.select({ id: lenderSignatories.id }).from(lenderSignatories).where(and(eq(lenderSignatories.lenderId, lenderId), eq(lenderSignatories.status, "active"), eq(lenderSignatories.kycStatus, "verified")));
    if (!signer) throw new DomainError("NO_SIGNATORY", "Verify at least one authorised signatory first");
    const [signed] = await tx.select({ id: lenderAgreements.id }).from(lenderAgreements).where(and(eq(lenderAgreements.lenderId, lenderId), eq(lenderAgreements.status, "signed")));
    if (signed) throw new DomainError("ALREADY_SIGNED", "This lender has already signed its agreement");
    const [last] = await tx.select().from(lenderAgreements).where(eq(lenderAgreements.lenderId, lenderId)).orderBy(desc(lenderAgreements.docVersion)).limit(1);
    if (last?.status === "sent") await tx.update(lenderAgreements).set({ status: "superseded", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(lenderAgreements.id, last.id));
    const terms = await lenderTerms(tx);
    const version = (last?.docVersion ?? 0) + 1;
    const body = lenderAgreementText({ lenderName: l.lender.legalName ?? l.orgName, code: l.lender.code, feeBps: l.lender.feeBps, nonCircumventionMonths: terms.non_circumvention_months, issuedAt: new Date(), version });
    const [a] = await tx
      .insert(lenderAgreements)
      .values({ lenderId, orgId: l.lender.orgId, docVersion: version, feeBps: l.lender.feeBps, nonCircumventionMonths: terms.non_circumvention_months, body, sha256: sha256(body), createdBy: ctx.principal.userId })
      .returning();
    await tx.update(lenders).set({ status: "pending_agreement", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(and(eq(lenders.id, lenderId), eq(lenders.status, "pending_kyc")));
    await writeAudit(tx, actorOf(ctx), { action: "lender.agreement_issued", entityType: "lender_agreement", entityId: a!.id, after: { version, sha256: a!.sha256, feeBps: a!.feeBps } });
    await notifyOrg(tx, l.lender.orgId, "Your lender agreement is ready to sign", "Your fee and non-circumvention agreement is ready. An authorised signatory can sign it in the lender portal.", "lender_admin");
    return a!;
  });
}

/** Suspending a lender hides every deal from it at once (its deal room grants stop working). */
export async function setLenderStatus(ctx: RequestContext, lenderId: string, status: "active" | "suspended", reason: string) {
  if (reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Write a reason of at least 5 characters");
  return act(ctx, "lender.manage", {}, async (tx) => {
    const [l] = await tx.select().from(lenders).where(eq(lenders.id, lenderId)).for("update");
    if (!l) throw new DomainError("NOT_FOUND", "Lender not found");
    if (status === "active") {
      const [signed] = await tx.select({ id: lenderAgreements.id }).from(lenderAgreements).where(and(eq(lenderAgreements.lenderId, l.id), eq(lenderAgreements.status, "signed")));
      if (!signed) throw new DomainError("NO_AGREEMENT", "The lender has not signed its agreement yet");
    }
    await tx.update(lenders).set({ status, suspendedReason: status === "suspended" ? reason : null, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(lenders.id, l.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.status_changed", entityType: "lender", entityId: l.id, before: { status: l.status }, after: { status, reason } });
    return { ok: true };
  });
}

/** Gives a lender access to one deal until a date. The deal room flow (NDA, teaser) arrives in M10. */
export async function grantDealRoom(ctx: RequestContext, input: { dealId: string; lenderOrgId: string; days?: number }) {
  return act(ctx, "deal_room.manage", {}, async (tx) => {
    const [l] = await tx.select().from(lenders).where(eq(lenders.orgId, input.lenderOrgId));
    if (!l) throw new DomainError("NOT_LENDER", "That organisation is not an onboarded lender");
    if (l.status !== "active") throw new DomainError("LENDER_NOT_ACTIVE", "The lender has not signed its agreement, so it cannot be given any deal");
    const days = input.days ?? (await lenderTerms(tx)).grant_days;
    const [g] = await tx.insert(dealRoomGrants).values({ dealId: input.dealId, lenderOrgId: input.lenderOrgId, expiresAt: new Date(Date.now() + days * 86_400_000), grantedBy: ctx.principal.userId, createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "deal_room.granted", entityType: "deal_room_grant", entityId: g!.id, after: { dealId: input.dealId, lenderOrgId: input.lenderOrgId, expiresAt: g!.expiresAt } });
    return g!;
  });
}

// ---------------------------------------------------------------- lender side

/** The lender portal's own view (RLS limits every read to the lender's organisation). */
export async function lenderPortal(ctx: RequestContext) {
  return read(ctx, "lender.profile.view", async (tx) => {
    const [l] = await tx.select({ id: lenders.id }).from(lenders).where(eq(lenders.orgId, ctx.principal.activeOrgId));
    if (!l) return null;
    const b = await lenderBundle(tx, l.id);
    const [me] = await tx.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, ctx.principal.userId));
    const mySignatory = b?.signatories.find((s) => s.email.toLowerCase() === me?.email.toLowerCase()) ?? null;
    // Deals are visible only through RLS: a live grant and an active lender with a signed agreement.
    const visibleDeals = await tx.select({ id: deals.id, code: deals.code, name: deals.name }).from(deals).orderBy(desc(deals.createdAt)).limit(50);
    return { ...b!, mySignatory, visibleDeals, template: b?.active ? null : await profileTemplate(tx) };
  });
}

const entitySchema = z.object({
  legalName: z.string().trim().min(3).max(200),
  regulatorRef: z.string().trim().max(60).optional(),
  pan: z.union([z.literal(""), pan]).optional(),
  registeredAddress: z.string().trim().max(500).optional(),
});

export async function saveLenderEntity(ctx: RequestContext, raw: z.input<typeof entitySchema>) {
  const input = entitySchema.parse(raw);
  const panFields = await encPan(input.pan || undefined);
  return act(ctx, "lender.profile.edit", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [l] = await tx.select().from(lenders).where(eq(lenders.orgId, ctx.principal.activeOrgId)).for("update");
    if (!l) throw new DomainError("NOT_ONBOARDED", "Your organisation has not been onboarded as a lender yet");
    const panChanged = Boolean(input.pan) && panFields.panHash !== l.panHash;
    const nameChanged = input.legalName !== l.legalName;
    await tx
      .update(lenders)
      .set({ legalName: input.legalName, regulatorRef: input.regulatorRef || null, registeredAddress: input.registeredAddress || null, ...panFields, ...(panChanged || nameChanged ? { kybStatus: "not_started", kybCheckedAt: null } : {}), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: l.version + 1 })
      .where(eq(lenders.id, l.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.entity_updated", entityType: "lender", entityId: l.id, after: { legalName: input.legalName, regulatorRef: input.regulatorRef ?? null, panLast4: panFields.panLast4 ?? l.panLast4, recheckNeeded: panChanged || nameChanged } });
    return { ok: true };
  });
}

const signatorySchema = z.object({
  fullName: z.string().trim().min(3).max(120),
  designation: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  pan: pan,
  authorityRef: z.string().trim().max(120).optional(),
});

export async function addSignatory(ctx: RequestContext, raw: z.input<typeof signatorySchema>) {
  const input = signatorySchema.parse(raw);
  const panFields = await encPan(input.pan);
  return act(ctx, "lender.profile.edit", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [l] = await tx.select().from(lenders).where(eq(lenders.orgId, ctx.principal.activeOrgId));
    if (!l) throw new DomainError("NOT_ONBOARDED", "Your organisation has not been onboarded as a lender yet");
    const [dupe] = await tx.select({ id: lenderSignatories.id }).from(lenderSignatories).where(and(eq(lenderSignatories.lenderId, l.id), eq(lenderSignatories.email, input.email), eq(lenderSignatories.status, "active")));
    if (dupe) throw new DomainError("DUPLICATE", "A signatory with this email is already listed");
    const [s] = await tx.insert(lenderSignatories).values({ lenderId: l.id, orgId: l.orgId, fullName: input.fullName, designation: input.designation, email: input.email, authorityRef: input.authorityRef || null, ...panFields, createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "lender.signatory_added", entityType: "lender_signatory", entityId: s!.id, after: { fullName: input.fullName, designation: input.designation, email: input.email, panLast4: panFields.panLast4 } });
    return s!;
  });
}

export async function removeSignatory(ctx: RequestContext, signatoryId: string) {
  return act(ctx, "lender.profile.edit", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [s] = await tx.select().from(lenderSignatories).where(eq(lenderSignatories.id, signatoryId));
    if (!s || s.orgId !== ctx.principal.activeOrgId || s.status !== "active") throw new DomainError("NOT_FOUND", "Signatory not found");
    await tx.update(lenderSignatories).set({ status: "removed", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(lenderSignatories.id, s.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.signatory_removed", entityType: "lender_signatory", entityId: s.id, before: { fullName: s.fullName } });
    return { ok: true };
  });
}

const signSchema = z.object({
  agreementId: z.string().uuid(),
  fullName: z.string().trim().min(3, "Type your full name").max(120),
  confirm: z.literal(true, { message: "Tick the box to confirm you are signing for your organisation" }),
});

/**
 * An authorised signatory signs the agreement (mock e-sign). The signer's email must match a
 * verified signatory; the text must still match its fingerprint. Signing makes the lender active.
 */
export async function signLenderAgreement(ctx: RequestContext, raw: z.input<typeof signSchema>) {
  const input = signSchema.parse(raw);
  return act(ctx, "lender.agreement.sign", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [a] = await tx.select().from(lenderAgreements).where(eq(lenderAgreements.id, input.agreementId)).for("update");
    if (!a || a.orgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Agreement not found");
    if (a.status !== "sent") throw new DomainError("CLOSED", a.status === "signed" ? "This agreement is already signed" : "This agreement has been replaced");
    if (sha256(a.body) !== a.sha256) throw new DomainError("TAMPERED", "The agreement text does not match its fingerprint; it cannot be signed");
    const [me] = await tx.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, ctx.principal.userId));
    const [signatory] = await tx
      .select()
      .from(lenderSignatories)
      .where(and(eq(lenderSignatories.lenderId, a.lenderId), eq(lenderSignatories.status, "active"), sql`lower(${lenderSignatories.email}) = lower(${me?.email ?? ""})`));
    if (!signatory) throw new DomainError("NOT_SIGNATORY", "Only a listed authorised signatory can sign; your email is not on the list");
    if (signatory.kycStatus !== "verified") throw new DomainError("SIGNATORY_NOT_VERIFIED", "Your identity check as a signatory is not complete yet");
    const now = new Date();
    await tx
      .update(lenderAgreements)
      .set({ status: "signed", signedAt: now, signedBy: ctx.principal.userId, signatoryId: signatory.id, signedName: input.fullName, signedIp: ctx.meta.ip ?? null, updatedAt: now, updatedBy: ctx.principal.userId })
      .where(eq(lenderAgreements.id, a.id));
    await tx.update(lenders).set({ status: "active", activatedAt: now, updatedAt: now, updatedBy: ctx.principal.userId }).where(and(eq(lenders.id, a.lenderId), eq(lenders.status, "pending_agreement")));
    const sig = await getESign().sign({ documentSha256: a.sha256, signerName: input.fullName, signerUserId: ctx.principal.userId, ip: ctx.meta.ip ?? null });
    await writeAudit(tx, actorOf(ctx), { action: "lender.agreement_signed", entityType: "lender_agreement", entityId: a.id, after: { sha256: a.sha256, name: input.fullName, signatoryId: signatory.id, method: sig.method, signatureRef: sig.reference } });
    await notifyRole(tx, "structuring_lead", "A lender signed its agreement", `${input.fullName} signed version ${a.docVersion} of the lender agreement. The lender can now be shown deals.`);
    return { ok: true };
  });
}

const proposeSchema = z.object({ profile: lenderProfileSchema, changeNote: z.string().trim().min(5, "Say what changed and why").max(500) });

/** The lender's admin proposes a new profile version. It applies only when a platform checker approves it. */
export async function proposeProfile(ctx: RequestContext, raw: z.input<typeof proposeSchema>) {
  const input = proposeSchema.parse(raw);
  return act(ctx, "lender.profile.edit", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [l] = await tx.select().from(lenders).where(eq(lenders.orgId, ctx.principal.activeOrgId)).for("update");
    if (!l) throw new DomainError("NOT_ONBOARDED", "Your organisation has not been onboarded as a lender yet");
    const [pending] = await tx.select({ id: lenderProfileVersions.id }).from(lenderProfileVersions).where(and(eq(lenderProfileVersions.lenderId, l.id), eq(lenderProfileVersions.status, "pending")));
    if (pending) throw new DomainError("PENDING_EXISTS", "A proposed version is already waiting for approval; withdraw it first");
    const [active] = await tx.select().from(lenderProfileVersions).where(and(eq(lenderProfileVersions.lenderId, l.id), eq(lenderProfileVersions.status, "active")));
    const diff = diffProfiles(active?.profile ?? {}, input.profile);
    if (active && diff.length === 0) throw new DomainError("NO_CHANGE", "Nothing has changed from the current version");
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`coalesce(max(version_no), 0)::int` }).from(lenderProfileVersions).where(eq(lenderProfileVersions.lenderId, l.id));
    const [v] = await tx
      .insert(lenderProfileVersions)
      .values({ lenderId: l.id, orgId: l.orgId, versionNo: n + 1, profile: input.profile, changeNote: input.changeNote, proposedBy: ctx.principal.userId, createdBy: ctx.principal.userId })
      .returning();
    const cr = await createChangeRequestTx(tx, ctx, {
      type: "lender_profile.change",
      orgId: l.orgId,
      summary: `Lender ${l.code}: requirement profile version ${v!.versionNo} (${diff.length} change${diff.length === 1 ? "" : "s"})`,
      payload: { versionId: v!.id, lenderId: l.id },
      reason: input.changeNote,
    });
    await tx.update(lenderProfileVersions).set({ changeRequestId: cr.id }).where(eq(lenderProfileVersions.id, v!.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.profile_proposed", entityType: "lender_profile_version", entityId: v!.id, after: { versionNo: v!.versionNo, changes: diff.map((d) => d.path) } });
    await notifyRole(tx, "structuring_lead", "A lender profile change needs checking", `Lender ${l.code} proposed requirement profile version ${v!.versionNo}.`);
    return v!;
  });
}

async function closeVersion(tx: Tx, payload: { versionId: string }, status: "rejected" | "withdrawn", ctx: RequestContext, note: string | null) {
  await tx
    .update(lenderProfileVersions)
    .set({ status, decidedBy: ctx.principal.userId, decidedAt: new Date(), decisionNote: note, updatedAt: new Date(), updatedBy: ctx.principal.userId })
    .where(and(eq(lenderProfileVersions.id, payload.versionId), eq(lenderProfileVersions.status, "pending")));
}

registerChangeType("lender_profile.change", {
  maker: "lender.profile.edit",
  apply: async (tx, payload: { versionId: string; lenderId: string }, cr, ctx) => {
    const [v] = await tx.select().from(lenderProfileVersions).where(eq(lenderProfileVersions.id, payload.versionId)).for("update");
    if (!v || v.status !== "pending") throw new DomainError("NOT_PENDING", "This profile version is no longer waiting");
    lenderProfileSchema.parse(v.profile);
    const now = new Date();
    await tx.update(lenderProfileVersions).set({ status: "superseded", updatedAt: now, updatedBy: ctx.principal.userId }).where(and(eq(lenderProfileVersions.lenderId, v.lenderId), eq(lenderProfileVersions.status, "active")));
    await tx.update(lenderProfileVersions).set({ status: "active", decidedBy: ctx.principal.userId, decidedAt: now, effectiveFrom: now, updatedAt: now, updatedBy: ctx.principal.userId }).where(eq(lenderProfileVersions.id, v.id));
    await writeAudit(tx, actorOf(ctx), { action: "lender.profile_activated", entityType: "lender_profile_version", entityId: v.id, after: { versionNo: v.versionNo, changeRequestId: cr.id } });
    await notifyOrg(tx, v.orgId, "Your requirement profile change is live", `Version ${v.versionNo} of your requirement profile was approved and now applies to matching.`, "lender_admin");
    return { versionNo: v.versionNo };
  },
  onReject: async (tx, payload: { versionId: string }, cr, ctx) => {
    const byMaker = cr.makerId === ctx.principal.userId;
    await closeVersion(tx, payload, byMaker ? "withdrawn" : "rejected", ctx, null);
    if (!byMaker) await notifyOrg(tx, cr.orgId!, "Your requirement profile change was sent back", "The arranger's checker did not approve your proposed profile change. You can propose a revised version in the lender portal.", "lender_admin");
  },
});

/** The pending profile version's change request, for the staff approve and reject buttons. */
export async function pendingProfileRequest(tx: Tx, versionId: string) {
  const [cr] = await tx.select().from(changeRequests).where(and(eq(changeRequests.type, "lender_profile.change"), eq(changeRequests.status, "pending"), sql`${changeRequests.payload}->>'versionId' = ${versionId}`));
  return cr ?? null;
}

export async function lenderReadiness(tx: Tx, orgId: string) {
  const [l] = await tx.select().from(lenders).where(eq(lenders.orgId, orgId));
  return l ?? null;
}

