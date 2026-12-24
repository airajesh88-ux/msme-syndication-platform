import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { isValidPan } from "@msme/adapters";
import { rolesInActiveOrg } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { borrowerProfiles, consents, dataPulls, organizations, persons, type Tx } from "@msme/db";
import { getFieldCrypto } from "../adapters";
import { act, actorOf, DomainError, logStaffAccess, read, type RequestContext } from "../context";
import { inviteUser } from "../admin/users";

export const CONSTITUTIONS = ["Private limited company", "Public limited company", "LLP", "Partnership firm", "Proprietorship"] as const;

const pan = z.string().trim().toUpperCase().refine(isValidPan, "PAN must look like ABCDE1234F");

const profileSchema = z.object({
  legalName: z.string().trim().min(3).max(200),
  constitution: z.enum(CONSTITUTIONS),
  pan: z.union([z.literal(""), pan]).optional(),
  gstin: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, "GSTIN must be 15 characters, like 27ABCDE1234F1Z5")]).optional(),
  cin: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/, "CIN must be 21 characters")]).optional(),
  incorporatedOn: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional(),
  registeredAddress: z.string().trim().max(500).optional(),
});

const isAdmin = (ctx: RequestContext) => rolesInActiveOrg(ctx.principal).some((m) => m.roleKey === "borrower_admin");

async function encPan(value?: string) {
  if (!value) return {};
  const c = getFieldCrypto();
  return { panEnc: await c.encrypt(value), panHash: c.lookupHash(value), panLast4: value.slice(-4) };
}

/** The borrower's admin keeps the company record. Changing the PAN resets the KYB result. */
export async function saveCompanyProfile(ctx: RequestContext, raw: z.input<typeof profileSchema>) {
  const input = profileSchema.parse(raw);
  if (!isAdmin(ctx)) throw new DomainError("NOT_SIGNATORY", "Only the company's admin can change the company record");
  const panFields = await encPan(input.pan || undefined);
  return act(ctx, "consent.manage", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [existing] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, ctx.principal.activeOrgId));
    const values = {
      legalName: input.legalName,
      constitution: input.constitution,
      gstin: input.gstin || null,
      cin: input.cin || null,
      incorporatedOn: input.incorporatedOn || null,
      registeredAddress: input.registeredAddress || null,
      ...panFields,
    };
    const panChanged = Boolean(input.pan) && panFields.panHash !== existing?.panHash;
    if (existing) {
      await tx
        .update(borrowerProfiles)
        .set({ ...values, ...(panChanged ? { kybStatus: "not_started", kybCheckedAt: null } : {}), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: existing.version + 1 })
        .where(eq(borrowerProfiles.id, existing.id));
    } else {
      await tx.insert(borrowerProfiles).values({ orgId: ctx.principal.activeOrgId, ...values, createdBy: ctx.principal.userId });
    }
    await writeAudit(tx, actorOf(ctx), { action: existing ? "borrower.profile_updated" : "borrower.profile_created", entityType: "borrower_profile", entityId: ctx.principal.activeOrgId, after: { legalName: values.legalName, constitution: values.constitution, gstin: values.gstin, cin: values.cin, panLast4: panFields.panLast4 ?? existing?.panLast4 ?? null, panChanged } });
    return { ok: true };
  });
}

const personSchema = z.object({
  id: z.string().uuid().optional(),
  fullName: z.string().trim().min(3).max(120),
  email: z.union([z.literal(""), z.string().trim().email()]).optional(),
  pan: z.union([z.literal(""), pan]).optional(),
  isPromoter: z.boolean().default(false),
  isDirector: z.boolean().default(false),
  isGuarantor: z.boolean().default(false),
});

export async function savePerson(ctx: RequestContext, raw: z.input<typeof personSchema>) {
  const input = personSchema.parse(raw);
  if (!isAdmin(ctx)) throw new DomainError("NOT_SIGNATORY", "Only the company's admin can change the people listed");
  if (!input.isPromoter && !input.isDirector && !input.isGuarantor) throw new DomainError("INVALID", "Tick at least one: promoter, director or guarantor");
  const panFields = await encPan(input.pan || undefined);
  return act(ctx, "consent.manage", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const values = { fullName: input.fullName, email: input.email || null, isPromoter: input.isPromoter, isDirector: input.isDirector, isGuarantor: input.isGuarantor, ...panFields };
    let id = input.id;
    if (id) {
      const [p] = await tx.select().from(persons).where(eq(persons.id, id));
      if (!p || p.orgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Person not found");
      const panChanged = Boolean(input.pan) && panFields.panHash !== p.panHash;
      await tx.update(persons).set({ ...values, ...(panChanged ? { kycStatus: "not_started", kycCheckedAt: null } : {}), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: p.version + 1 }).where(eq(persons.id, id));
    } else {
      const [p] = await tx.insert(persons).values({ orgId: ctx.principal.activeOrgId, ...values, createdBy: ctx.principal.userId }).returning();
      id = p!.id;
    }
    await writeAudit(tx, actorOf(ctx), { action: input.id ? "borrower.person_updated" : "borrower.person_added", entityType: "person", entityId: id, after: { fullName: values.fullName, isPromoter: values.isPromoter, isDirector: values.isDirector, isGuarantor: values.isGuarantor, panLast4: panFields.panLast4 ?? null } });
    return { id };
  });
}

/** Invites a guarantor to sign in, so they can see and give their own consents. */
export async function inviteGuarantor(ctx: RequestContext, personId: string) {
  const p = await read(ctx, "org.users.manage", async (tx) => (await tx.select().from(persons).where(eq(persons.id, personId)))[0]);
  if (!p || p.orgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Person not found");
  if (!p.isGuarantor && !p.isPromoter) throw new DomainError("INVALID", "Only promoters and guarantors are invited to give personal consents");
  if (!p.email) throw new DomainError("NO_EMAIL", "Add an email address for this person first");
  const inv = await inviteUser(ctx, { orgId: ctx.principal.activeOrgId, email: p.email, name: p.fullName, roleKey: "guarantor" });
  const invitationId = "invitationId" in inv ? inv.invitationId : null;
  await act(ctx, "org.users.manage", { orgId: ctx.principal.activeOrgId }, (tx) => tx.update(persons).set({ invitationId, updatedAt: new Date() }).where(eq(persons.id, p.id)));
  return inv;
}

async function onboardingViewTx(tx: Tx, orgId: string) {
  const [org] = await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [profile] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, orgId));
  const people = await tx.select().from(persons).where(eq(persons.orgId, orgId)).orderBy(asc(persons.createdAt));
  const cons = await tx.select().from(consents).where(and(eq(consents.orgId, orgId)));
  const pulls = await tx.select().from(dataPulls).where(eq(dataPulls.orgId, orgId));
  return { org: org ?? null, profile: profile ?? null, people, consents: cons, pulls };
}

/** Staff view of a borrower's onboarding: company, people, KYC results, consents and pulls. */
export async function borrowerOnboarding(ctx: RequestContext, orgId: string) {
  return read(ctx, "borrower.view", async (tx) => {
    await logStaffAccess(tx, ctx, { orgId }, "borrower.onboarding");
    return onboardingViewTx(tx, orgId);
  });
}

/** The borrower's own view of its company record. */
export async function myCompany(ctx: RequestContext) {
  return read(ctx, "consent.manage", (tx) => onboardingViewTx(tx, ctx.principal.activeOrgId));
}
