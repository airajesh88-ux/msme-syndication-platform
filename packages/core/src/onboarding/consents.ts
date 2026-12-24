import { and, asc, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { rolesInActiveOrg } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { authUser, consentEvents, consents, organizations, persons, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { defineJob } from "../jobs/runner";
import { sha256 } from "../crm/documents";

/** What each consent allows. The exact text shown is stored with its fingerprint. Synthetic PoC wording. */
export const CONSENT_PURPOSES = {
  kyc_verification: {
    label: "Identity checks (KYC and KYB)",
    scope: "company",
    text: "We allow the arranger to verify the identity of the company and of its promoters and directors with identity and registry sources, using the details we provide. We confirm that our promoters and directors have agreed to this.",
  },
  gst_pull: {
    label: "GST data",
    scope: "company",
    text: "We allow the arranger to fetch the company's GST returns and filing history for the purpose of assessing our loan request.",
  },
  bank_statement_analysis: {
    label: "Bank statement analysis",
    scope: "company",
    text: "We allow the arranger to analyse the bank statements we upload, to assess cash flows for our loan request.",
  },
  share_with_lenders: {
    label: "Sharing with lenders",
    scope: "company",
    text: "We allow the arranger to share our information and documents with prospective lenders under confidentiality, for our loan request.",
  },
  bureau_pull: {
    label: "Credit bureau check (personal)",
    scope: "person",
    text: "I allow the arranger to obtain my credit report from a credit bureau, as a promoter or guarantor of the company's loan request.",
  },
} as const;
export type ConsentPurpose = keyof typeof CONSENT_PURPOSES;
export const CONSENT_PURPOSE_KEYS = Object.keys(CONSENT_PURPOSES) as ConsentPurpose[];

async function validityDays(tx: Tx, purpose: ConsentPurpose) {
  const v = await getEffectiveConfigTx(tx, "consent.validity_days");
  const map = (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "consent.validity_days")!.initial) as Record<string, number>;
  return map[purpose] ?? 90;
}

/** The person record for the signed-in user (matched by email), for a person's own consents. */
async function myPerson(tx: Tx, ctx: RequestContext) {
  const [u] = await tx.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, ctx.principal.userId));
  if (!u) return null;
  const [p] = await tx.select().from(persons).where(and(eq(persons.orgId, ctx.principal.activeOrgId), sql`lower(${persons.email}) = lower(${u.email})`));
  return p ?? null;
}

const giveSchema = z.object({ purpose: z.enum(CONSENT_PURPOSE_KEYS as [ConsentPurpose, ...ConsentPurpose[]]), confirm: z.literal(true, { message: "Tick the box to give this consent" }) });

/**
 * Gives a consent. Company consents come from the borrower's admin; a personal consent comes
 * from that person, signed in with their own account. A new consent replaces an active one.
 */
export async function giveConsent(ctx: RequestContext, raw: z.input<typeof giveSchema>) {
  const input = giveSchema.parse(raw);
  const def = CONSENT_PURPOSES[input.purpose];
  return act(ctx, "consent.manage", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    if (ctx.principal.activeOrgType !== "borrower") throw new DomainError("NOT_BORROWER", "Consents are given by the borrower");
    let subjectPersonId: string | null = null;
    if (def.scope === "company") {
      if (!rolesInActiveOrg(ctx.principal).some((m) => m.roleKey === "borrower_admin")) throw new DomainError("NOT_SIGNATORY", "Only the company's admin can give company consents");
    } else {
      const me = await myPerson(tx, ctx);
      if (!me) throw new DomainError("NO_PERSON", "This consent is personal; the company has not listed you as a promoter or guarantor with this email");
      subjectPersonId = me.id;
    }
    const now = new Date();
    const old = await tx
      .update(consents)
      .set({ status: "withdrawn", withdrawnAt: now, withdrawnBy: ctx.principal.userId })
      .where(and(eq(consents.orgId, ctx.principal.activeOrgId), eq(consents.purpose, input.purpose), eq(consents.status, "active"), subjectPersonId ? eq(consents.subjectPersonId, subjectPersonId) : isNull(consents.subjectPersonId)))
      .returning({ id: consents.id });
    for (const o of old) await tx.insert(consentEvents).values({ consentId: o.id, orgId: ctx.principal.activeOrgId, event: "withdrawn", actorUserId: ctx.principal.userId });
    const days = await validityDays(tx, input.purpose);
    const [c] = await tx
      .insert(consents)
      .values({
        orgId: ctx.principal.activeOrgId,
        subjectPersonId,
        purpose: input.purpose,
        text: def.text,
        textSha256: sha256(def.text),
        givenBy: ctx.principal.userId,
        givenAt: now,
        expiresAt: new Date(now.getTime() + days * 86_400_000),
        givenIp: ctx.meta.ip ?? null,
      })
      .returning();
    await tx.insert(consentEvents).values({ consentId: c!.id, orgId: c!.orgId, event: "given", actorUserId: ctx.principal.userId });
    await writeAudit(tx, actorOf(ctx), { action: "consent.given", entityType: "consent", entityId: c!.id, after: { purpose: input.purpose, expiresAt: c!.expiresAt, subjectPersonId, textSha256: c!.textSha256 } });
    return c!;
  });
}

export async function withdrawConsent(ctx: RequestContext, consentId: string) {
  return act(ctx, "consent.manage", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [c] = await tx.select().from(consents).where(eq(consents.id, consentId)).for("update");
    if (!c || c.orgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Consent not found");
    if (c.status !== "active") throw new DomainError("CLOSED", "This consent is no longer active");
    if (c.subjectPersonId) {
      const me = await myPerson(tx, ctx);
      if (me?.id !== c.subjectPersonId) throw new DomainError("NOT_YOURS", "Only the person who gave this consent can withdraw it");
    } else if (!rolesInActiveOrg(ctx.principal).some((m) => m.roleKey === "borrower_admin")) {
      throw new DomainError("NOT_SIGNATORY", "Only the company's admin can withdraw company consents");
    }
    await tx.update(consents).set({ status: "withdrawn", withdrawnAt: new Date(), withdrawnBy: ctx.principal.userId }).where(eq(consents.id, c.id));
    await tx.insert(consentEvents).values({ consentId: c.id, orgId: c.orgId, event: "withdrawn", actorUserId: ctx.principal.userId });
    await writeAudit(tx, actorOf(ctx), { action: "consent.withdrawn", entityType: "consent", entityId: c.id, after: { purpose: c.purpose } });
    return { ok: true };
  });
}

/** The borrower's (or guarantor's) own consents: company consents, and personal ones for this user. */
export async function myConsents(ctx: RequestContext) {
  return read(ctx, "consent.manage", async (tx) => {
    const me = await myPerson(tx, ctx);
    const rows = await tx.select().from(consents).where(eq(consents.orgId, ctx.principal.activeOrgId)).orderBy(desc(consents.givenAt));
    const isAdmin = rolesInActiveOrg(ctx.principal).some((m) => m.roleKey === "borrower_admin");
    return {
      me,
      isAdmin,
      consents: rows.filter((c) => (c.subjectPersonId ? c.subjectPersonId === me?.id : isAdmin)),
    };
  });
}

/** Active, unexpired consent for an organisation, purpose and (for personal purposes) person. */
export async function activeConsentTx(tx: Tx, orgId: string, purpose: ConsentPurpose, personId?: string | null) {
  const scope = CONSENT_PURPOSES[purpose].scope;
  const [c] = await tx
    .select()
    .from(consents)
    .where(
      and(
        eq(consents.orgId, orgId),
        eq(consents.purpose, purpose),
        eq(consents.status, "active"),
        gt(consents.expiresAt, new Date()),
        scope === "person" ? eq(consents.subjectPersonId, personId ?? "00000000-0000-0000-0000-000000000000") : isNull(consents.subjectPersonId),
      ),
    )
    .orderBy(desc(consents.givenAt))
    .limit(1);
  return c ?? null;
}

/** Consent register (module 14) for staff. */
export async function consentRegister(ctx: RequestContext, filter: { status?: string } = {}) {
  return read(ctx, "consent.view", async (tx) =>
    tx
      .select({ c: consents, org: organizations.name, person: persons.fullName, givenBy: authUser.name, uses: sql<number>`(select count(*)::int from consent_events e where e.consent_id = ${consents.id} and e.event = 'used')` })
      .from(consents)
      .innerJoin(organizations, eq(organizations.id, consents.orgId))
      .leftJoin(persons, eq(persons.id, consents.subjectPersonId))
      .leftJoin(authUser, eq(authUser.id, consents.givenBy))
      .where(filter.status ? eq(consents.status, filter.status) : undefined)
      .orderBy(asc(organizations.name), desc(consents.givenAt))
      .limit(500),
  );
}

defineJob("consents.expire", "Mark consents past their expiry date as expired", async (tx) => {
  const expired = await tx
    .update(consents)
    .set({ status: "expired" })
    .where(and(eq(consents.status, "active"), lte(consents.expiresAt, new Date())))
    .returning({ id: consents.id, orgId: consents.orgId, purpose: consents.purpose });
  for (const c of expired) {
    await tx.insert(consentEvents).values({ consentId: c.id, orgId: c.orgId, event: "expired" });
    await writeAudit(tx, { userId: null, orgId: null }, { action: "consent.expired", entityType: "consent", entityId: c.id, after: { purpose: c.purpose } });
  }
  return { expired: expired.length };
});
