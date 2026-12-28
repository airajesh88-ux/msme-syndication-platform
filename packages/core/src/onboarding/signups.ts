import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPermissionInActiveOrg, ROLES } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import {
  authPasskey,
  authUser,
  changeRequests,
  leads,
  memberships,
  organizations,
  signupApplications,
  SYSTEM_CONTEXT,
  withTenant,
  type SignupProfileType,
  type Tx,
} from "@msme/db";
import { getEmail } from "../adapters";
import { createChangeRequestTx, registerChangeType } from "../change-requests";
import { termsStatus } from "../compliance/service";
import { act, actorOf, DomainError, read, tenantOf, type RequestContext } from "../context";
import { notifyRole } from "../controls/exceptions";
import { nextLeadCode, TURNOVER_BANDS } from "../crm/leads";
import { createPartnerRecordTx } from "../crm/partners";
import { createLenderRecordTx, LENDER_TYPES, type LenderType } from "../lenders/service";

/**
 * Self sign-up (onboarding redesign). A person creates their own account and a profile for their
 * organisation. Until platform staff approve it, the account has no membership, so it reaches no
 * deal, document or other organisation's data; row-level security limits it to its own application.
 */

export const SIGNUP_PROFILES: Record<SignupProfileType, { label: string; who: string; role: string; needsSecondFactor: boolean }> = {
  borrower: { label: "Borrower", who: "A manufacturing business looking for a loan", role: "borrower_admin", needsSecondFactor: true },
  lender: { label: "Lender", who: "A bank, NBFC, fund or family office that lends to businesses", role: "lender_admin", needsSecondFactor: true },
  partner: { label: "Referral partner", who: "A chartered accountant, adviser or agent who introduces businesses", role: "partner_user", needsSecondFactor: false },
};

export const PARTNER_KINDS = { chartered_accountant: "Chartered accountant", loan_adviser: "Loan adviser or DSA", consultant: "Business consultant", other: "Other" } as const;

export const SIGNUP_STATUS_LABELS: Record<string, string> = {
  draft: "Not sent yet",
  submitted: "Waiting for review",
  approval_pending: "Approved by a reviewer, waiting for a second check",
  approved: "Approved",
  rejected: "Not approved",
  withdrawn: "Withdrawn",
};

const borrowerDetails = z.object({
  city: z.string().trim().min(2, "Give the city").max(80),
  sector: z.string().trim().min(2, "Pick the sector").max(80),
  turnoverBand: z.enum(TURNOVER_BANDS, { message: "Pick the yearly turnover" }),
  amountRupees: z.coerce.number().int().min(100_000, "At least ₹1,00,000").max(10_000_000_000),
  purpose: z.string().trim().max(1000).optional(),
});
const lenderDetails = z.object({
  lenderType: z.enum(Object.keys(LENDER_TYPES) as [LenderType, ...LenderType[]], { message: "Pick the kind of lender" }),
  city: z.string().trim().min(2, "Give the city").max(80),
  website: z.union([z.literal(""), z.string().trim().url("Give a full web address, like https://example.in").max(200)]).optional(),
  note: z.string().trim().max(1000).optional(),
});
const partnerDetails = z.object({
  partnerKind: z.enum(Object.keys(PARTNER_KINDS) as [keyof typeof PARTNER_KINDS, ...(keyof typeof PARTNER_KINDS)[]], { message: "Pick what kind of partner you are" }),
  city: z.string().trim().min(2, "Give the city").max(80),
  note: z.string().trim().max(1000).optional(),
});
const DETAILS = { borrower: borrowerDetails, lender: lenderDetails, partner: partnerDetails } as const;

const saveSchema = z.object({
  orgName: z.string().trim().min(3, "Give your organisation's name").max(160),
  contactName: z.string().trim().min(2).max(120),
  details: z.record(z.string(), z.unknown()),
});

const own = (userId: string) => ({ userId, orgId: null, platform: false });

async function ownOpenOrLatest(tx: Tx, userId: string) {
  const rows = await tx.select().from(signupApplications).where(eq(signupApplications.userId, userId)).orderBy(desc(signupApplications.createdAt)).limit(1);
  return rows[0] ?? null;
}

/** Called when the account is created: the first, empty draft of the profile. */
export async function createSignupDraftTx(tx: Tx, input: { userId: string; email: string; contactName: string; profileType: SignupProfileType; orgName?: string | null }, meta: { ip?: string | null; userAgent?: string | null }) {
  const [app] = await tx
    .insert(signupApplications)
    .values({ userId: input.userId, email: input.email, contactName: input.contactName, profileType: input.profileType, orgName: input.orgName ?? null, createdBy: input.userId, updatedBy: input.userId })
    .returning();
  await writeAudit(tx, { userId: input.userId, orgId: null, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null }, {
    action: "signup.account_created",
    entityType: "signup_application",
    entityId: app!.id,
    after: { profileType: input.profileType },
  });
  return app!;
}

/** Just the status of the person's latest application (for the session guard), or null. */
export async function mySignupStatus(userId: string): Promise<string | null> {
  const app = await withTenant(own(userId), (tx) => ownOpenOrLatest(tx, userId));
  return app?.status ?? null;
}

export interface SignupChecklist {
  application: typeof signupApplications.$inferSelect;
  steps: { key: "account" | "security" | "details" | "terms" | "submit"; label: string; done: boolean; required: boolean }[];
  secondFactor: boolean;
  termsAccepted: boolean;
  terms: { version: string; title: string; body: string };
  canSubmit: boolean;
}

/** The applicant's own application with its checklist, or null if they have none. */
export async function mySignup(userId: string): Promise<SignupChecklist | null> {
  const [app, factors, terms] = await Promise.all([
    withTenant(own(userId), (tx) => ownOpenOrLatest(tx, userId)),
    withTenant(SYSTEM_CONTEXT, async (tx) => {
      const [u] = await tx.select({ twoFactorEnabled: authUser.twoFactorEnabled }).from(authUser).where(eq(authUser.id, userId));
      const pk = await tx.select({ id: authPasskey.id }).from(authPasskey).where(eq(authPasskey.userId, userId)).limit(1);
      return Boolean(u?.twoFactorEnabled) || pk.length > 0;
    }),
    termsStatus(userId),
  ]);
  if (!app) return null;
  const profile = SIGNUP_PROFILES[app.profileType];
  const detailsDone = Boolean(app.orgName) && DETAILS[app.profileType].safeParse(app.details).success;
  const termsAccepted = !terms.due;
  const sent = app.status !== "draft";
  const steps: SignupChecklist["steps"] = [
    { key: "account", label: "Create your account and confirm your email", done: true, required: true },
    { key: "security", label: profile.needsSecondFactor ? "Protect your account with a passkey or an authenticator app" : "Protect your account with a passkey or an authenticator app (recommended)", done: factors, required: profile.needsSecondFactor },
    { key: "details", label: "Tell us about your organisation", done: detailsDone, required: true },
    { key: "terms", label: "Read and accept the platform terms and privacy notice", done: termsAccepted, required: true },
    { key: "submit", label: "Send your profile for review", done: sent, required: true },
  ];
  const canSubmit = app.status === "draft" && steps.filter((s) => s.key !== "submit" && s.required).every((s) => s.done);
  return { application: app, steps, secondFactor: factors, termsAccepted, terms: terms.current, canSubmit };
}

/** Saves the profile answers. Applicants can come back and change them until they send it. */
export async function saveMySignup(userId: string, raw: z.input<typeof saveSchema>, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  const input = saveSchema.parse(raw);
  return withTenant(own(userId), async (tx) => {
    const app = await ownOpenOrLatest(tx, userId);
    if (!app || app.status !== "draft") throw new DomainError("NOT_DRAFT", "This profile has already been sent for review");
    const details = DETAILS[app.profileType].parse(input.details);
    const [after] = await tx
      .update(signupApplications)
      .set({ orgName: input.orgName, contactName: input.contactName, details, updatedAt: new Date(), updatedBy: userId, version: app.version + 1 })
      .where(and(eq(signupApplications.id, app.id), eq(signupApplications.version, app.version)))
      .returning();
    if (!after) throw new DomainError("CONFLICT", "Your profile changed in another window. Reload and try again.");
    await writeAudit(tx, { userId, orgId: null, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null }, { action: "signup.details_saved", entityType: "signup_application", entityId: app.id, before: { orgName: app.orgName }, after: { orgName: after.orgName } });
    return after;
  });
}

/** Sends the profile to the review queue once every required step is done. */
export async function submitMySignup(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  const c = await mySignup(userId);
  if (!c) throw new DomainError("NOT_FOUND", "There is no profile to send");
  if (!c.canSubmit) {
    const missing = c.steps.filter((s) => s.required && !s.done && s.key !== "submit").map((s) => s.label.toLowerCase());
    throw new DomainError("INCOMPLETE", `Finish these steps first: ${missing.join("; ")}`);
  }
  const app = await withTenant(own(userId), async (tx) => {
    const [after] = await tx
      .update(signupApplications)
      .set({ status: "submitted", submittedAt: new Date(), updatedAt: new Date(), updatedBy: userId, version: c.application.version + 1 })
      .where(and(eq(signupApplications.id, c.application.id), eq(signupApplications.status, "draft"), eq(signupApplications.version, c.application.version)))
      .returning();
    if (!after) throw new DomainError("CONFLICT", "Your profile changed in another window. Reload and try again.");
    await writeAudit(tx, { userId, orgId: null, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null }, { action: "signup.submitted", entityType: "signup_application", entityId: after.id, after: { profileType: after.profileType, orgName: after.orgName } });
    return after;
  });
  // Staff notice (synthetic outbox) to the people who review sign-ups.
  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const subject = `New ${SIGNUP_PROFILES[app.profileType].label.toLowerCase()} sign-up: ${app.orgName}`;
    const body = `${app.contactName} signed up ${app.orgName} as a ${SIGNUP_PROFILES[app.profileType].label.toLowerCase()}. Review it under Staff > Sign-ups.`;
    await notifyRole(tx, app.profileType === "borrower" ? "relationship_manager" : "platform_admin", subject, body);
  });
  return app;
}

/** The applicant can withdraw a draft (for example to start again as a different profile type). */
export async function withdrawMySignup(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  return withTenant(own(userId), async (tx) => {
    const app = await ownOpenOrLatest(tx, userId);
    if (!app || app.status !== "draft") throw new DomainError("NOT_DRAFT", "Only a profile that has not been sent can be withdrawn here");
    await tx.update(signupApplications).set({ status: "withdrawn", updatedAt: new Date(), updatedBy: userId, version: app.version + 1 }).where(eq(signupApplications.id, app.id));
    await writeAudit(tx, { userId, orgId: null, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null }, { action: "signup.withdrawn", entityType: "signup_application", entityId: app.id });
    return { ok: true };
  });
}

/** After a rejection or withdrawal, the person may start a fresh profile. */
export async function restartMySignup(userId: string, profileType: SignupProfileType, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  if (!(profileType in SIGNUP_PROFILES)) throw new DomainError("INVALID", "Pick borrower, lender or referral partner");
  return withTenant(own(userId), async (tx) => {
    const app = await ownOpenOrLatest(tx, userId);
    if (!app) throw new DomainError("NOT_FOUND", "There is no earlier profile");
    if (["draft", "submitted", "approval_pending", "approved"].includes(app.status)) throw new DomainError("OPEN", "You already have a profile in progress");
    return createSignupDraftTx(tx, { userId, email: app.email, contactName: app.contactName, profileType, orgName: app.orgName }, meta);
  });
}

// ---------------------------------------------------------------- staff side

export async function listSignups(ctx: RequestContext, status?: string) {
  return read(ctx, "signup.review", async (tx) => {
    const where = status === "open" ? inArray(signupApplications.status, ["submitted", "approval_pending"]) : status ? eq(signupApplications.status, status) : undefined;
    return tx.select().from(signupApplications).where(where).orderBy(desc(signupApplications.submittedAt), desc(signupApplications.createdAt)).limit(200);
  });
}

export async function countOpenSignups(ctx: RequestContext) {
  return read(ctx, "signup.review", async (tx) => {
    const r = await tx.execute<{ n: number }>(sql`select count(*)::int n from signup_applications where status = 'submitted'`);
    return r.rows[0]?.n ?? 0;
  });
}

export async function getSignup(ctx: RequestContext, id: string) {
  return read(ctx, "signup.review", async (tx) => {
    const [app] = await tx.select().from(signupApplications).where(eq(signupApplications.id, id));
    if (!app) throw new DomainError("NOT_FOUND", "Sign-up not found");
    const [u] = await tx.select({ twoFactorEnabled: authUser.twoFactorEnabled, emailVerified: authUser.emailVerified, createdAt: authUser.createdAt }).from(authUser).where(eq(authUser.id, app.userId));
    const pk = await tx.select({ id: authPasskey.id }).from(authPasskey).where(eq(authPasskey.userId, app.userId)).limit(1);
    // Possible duplicates, so the reviewer can spot an organisation that is already here.
    const similar = app.orgName
      ? await tx.execute<{ id: string; name: string; type: string }>(
          sql`select id, name, type from organizations where lower(regexp_replace(name, '[^a-zA-Z0-9]', '', 'g')) = lower(regexp_replace(${app.orgName}, '[^a-zA-Z0-9]', '', 'g')) limit 5`,
        )
      : { rows: [] };
    // Where the approved organisation's own page is.
    let orgHref: string | null = null;
    if (app.orgId) {
      if (app.profileType === "borrower") orgHref = `/staff/borrowers/${app.orgId}`;
      else {
        const r = await tx.execute<{ id: string }>(app.profileType === "lender" ? sql`select id from lenders where org_id = ${app.orgId}` : sql`select id from referral_partners where org_id = ${app.orgId}`);
        if (r.rows[0]) orgHref = `/staff/${app.profileType === "lender" ? "lenders" : "partners"}/${r.rows[0].id}`;
      }
    }
    return { application: app, account: { secondFactor: Boolean(u?.twoFactorEnabled) || pk.length > 0, emailVerified: Boolean(u?.emailVerified), createdAt: u?.createdAt ?? null }, similar: similar.rows, orgHref };
  });
}

const decideSchema = z.object({ id: z.string().uuid(), reason: z.string().trim().min(5, "Write a reason of at least 5 characters").max(1000) });

async function loadSubmitted(tx: Tx, id: string) {
  const [app] = await tx.select().from(signupApplications).where(eq(signupApplications.id, id)).for("update");
  if (!app) throw new DomainError("NOT_FOUND", "Sign-up not found");
  if (app.status !== "submitted") throw new DomainError("NOT_PENDING", `This sign-up is ${SIGNUP_STATUS_LABELS[app.status]?.toLowerCase() ?? app.status}`);
  return app;
}

/** Creates the organisation, its record and the applicant's membership. Runs inside the approving transaction. */
async function provisionTx(tx: Tx, ctx: RequestContext, app: typeof signupApplications.$inferSelect) {
  if (app.userId === ctx.principal.userId) throw new DomainError("SOD", "You cannot approve your own sign-up");
  const name = app.orgName!;
  const [dupe] = await tx.select({ id: organizations.id }).from(organizations).where(sql`lower(${organizations.name}) = lower(${name})`);
  if (dupe) throw new DomainError("DUPLICATE", "An organisation with that name already exists. Turn this sign-up down and invite the person into the existing organisation instead.");
  const [org] = await tx.insert(organizations).values({ type: app.profileType, name, isSynthetic: false, createdBy: ctx.principal.userId, updatedBy: ctx.principal.userId }).returning();
  await writeAudit(tx, actorOf(ctx), { action: "org.created", entityType: "organization", entityId: org!.id, after: { name, type: app.profileType, fromSignup: app.id } });

  // The membership first, so the organisation's welcome notices reach the new admin.
  const roleKey = SIGNUP_PROFILES[app.profileType].role;
  const [m] = await tx.insert(memberships).values({ orgId: org!.id, userId: app.userId, roleKey, createdBy: ctx.principal.userId, updatedBy: ctx.principal.userId }).returning();
  await writeAudit(tx, actorOf(ctx), { action: "membership.assigned", entityType: "membership", entityId: m!.id, after: { ...m, fromSignup: app.id } });

  const details = app.details as Record<string, unknown>;
  if (app.profileType === "lender") {
    await createLenderRecordTx(tx, ctx, org!, details.lenderType as LenderType);
  } else if (app.profileType === "partner") {
    await createPartnerRecordTx(tx, ctx, org!);
  } else {
    // A borrower joins the sales pipeline as a new lead, owned by the reviewer if they work leads.
    const d = details as z.infer<typeof borrowerDetails>;
    const code = await nextLeadCode(tx);
    const ownsLeads = ctx.principal.memberships.some((m) => m.roleKey === "relationship_manager" || m.roleKey === "sales_head");
    const [lead] = await tx
      .insert(leads)
      .values({
        code,
        companyName: name,
        contactName: app.contactName,
        contactEmail: app.email,
        city: d.city,
        sector: d.sector,
        turnoverBand: d.turnoverBand,
        requestedAmountPaise: BigInt(d.amountRupees) * 100n,
        purpose: d.purpose ? `${d.purpose} (self sign-up)` : "Self sign-up",
        source: "direct",
        ownerUserId: ownsLeads ? ctx.principal.userId : null,
        createdBy: ctx.principal.userId,
      })
      .returning();
    await writeAudit(tx, actorOf(ctx), { action: "lead.created", entityType: "lead", entityId: lead!.id, after: { code, companyName: name, source: "self_signup", borrowerOrgId: org!.id } });
  }

  const [after] = await tx
    .update(signupApplications)
    .set({ status: "approved", orgId: org!.id, decidedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: app.version + 1 })
    .where(eq(signupApplications.id, app.id))
    .returning();
  await writeAudit(tx, actorOf(ctx), { action: "signup.approved", entityType: "signup_application", entityId: app.id, before: { status: app.status }, after: { status: "approved", orgId: org!.id, roleKey } });
  return after!;
}

async function emailDecision(app: { email: string; contactName: string; orgName: string | null; profileType: SignupProfileType }, approved: boolean, reason?: string) {
  const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  await getEmail().send(
    approved
      ? {
          to: app.email,
          subject: "Your profile is approved",
          text: `Hello ${app.contactName},\n\n${app.orgName} is now set up on the MSME syndication platform. Sign in at ${base}/sign-in to continue; your home page lists the next steps.\n`,
        }
      : {
          to: app.email,
          subject: "About your sign-up",
          text: `Hello ${app.contactName},\n\nWe could not approve the profile for ${app.orgName} yet. The reviewer wrote:\n\n${reason}\n\nYou can sign in at ${base}/sign-in to see this, and start a new profile if something needs correcting.\n`,
        },
  );
}

/** True when this person may approve a borrower or lender sign-up alone (a C-level executive). */
export function canApproveSignupAlone(ctx: RequestContext) {
  return hasPermissionInActiveOrg(ctx.principal, "signup.approve_sole");
}

/**
 * A C-level executive approves a borrower or lender sign-up alone. This replaces the second
 * check (maker and checker, SPEC 5.6) for this one decision. The compensating controls: the
 * permission needs a fresh second factor, it is held only by the C-level role (whose own
 * appointment needs two people), the approver cannot approve their own sign-up, the decision is
 * written to the audit log as a sole approval with the reason, and risk and compliance are told
 * at once so they can review it after the event.
 */
async function approveSignupAlone(ctx: RequestContext, input: z.infer<typeof decideSchema>) {
  const result = await act(ctx, "signup.approve_sole", {}, async (tx) => {
    const [app] = await tx.select().from(signupApplications).where(eq(signupApplications.id, input.id)).for("update");
    if (!app) throw new DomainError("NOT_FOUND", "Sign-up not found");
    if (app.userId === ctx.principal.userId) throw new DomainError("SOD", "You cannot review your own sign-up");
    if (app.status !== "submitted" && app.status !== "approval_pending") {
      throw new DomainError("NOT_PENDING", `This sign-up is ${SIGNUP_STATUS_LABELS[app.status]?.toLowerCase() ?? app.status}`);
    }
    if (app.status === "approval_pending" && app.changeRequestId) {
      // Already sent for a second check by a reviewer: close that request, since this decision settles it.
      await tx
        .update(changeRequests)
        .set({ status: "cancelled", checkerComment: "Settled by a C-level sole approval", decidedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: sql`${changeRequests.version} + 1` })
        .where(and(eq(changeRequests.id, app.changeRequestId), eq(changeRequests.status, "pending")));
      await writeAudit(tx, actorOf(ctx), { action: "change_request.cancelled", entityType: "change_request", entityId: app.changeRequestId, after: { reason: "settled by a C-level sole approval", applicationId: app.id } });
    }
    const roles = ctx.principal.memberships.filter((m) => m.orgId === ctx.principal.activeOrgId).map((m) => m.roleKey);
    await tx
      .update(signupApplications)
      .set({ status: "submitted", changeRequestId: null, reviewerId: ctx.principal.userId, decisionReason: input.reason, updatedAt: new Date(), updatedBy: ctx.principal.userId })
      .where(eq(signupApplications.id, app.id));
    const done = await provisionTx(tx, ctx, { ...app, status: "submitted" });
    await writeAudit(tx, actorOf(ctx), {
      action: "signup.sole_approved",
      entityType: "signup_application",
      entityId: app.id,
      before: { status: app.status, changeRequestId: app.changeRequestId },
      after: {
        status: "approved",
        orgId: done.orgId,
        profileType: app.profileType,
        reason: input.reason,
        approverRoles: roles,
        control: "C-level sole approval in place of maker and checker (SPEC 5.6)",
      },
    });
    const who = roles.map((r) => ROLES[r]?.name ?? r).join(", ");
    await notifyRole(
      tx,
      "risk_compliance",
      `Sole approval: ${app.orgName} (${SIGNUP_PROFILES[app.profileType].label.toLowerCase()})`,
      `A C-level executive (${who}) approved the ${SIGNUP_PROFILES[app.profileType].label.toLowerCase()} sign-up for ${app.orgName} alone, without a second check. Reason given: ${input.reason}\n\nThe decision is in the audit log as signup.sole_approved. Review it under Staff > Sign-ups.`,
    );
    return done;
  });
  await emailDecision(result, true).catch(() => undefined);
  return { status: "approved" as const, application: result, sole: true as const };
}

/**
 * A reviewer approves. A referral partner is set up at once. A borrower or lender account becomes
 * that organisation's admin, a privileged role, so a second person must check it (SPEC 5.6),
 * unless the reviewer is a C-level executive, who may approve it alone (approveSignupAlone).
 */
export async function approveSignup(ctx: RequestContext, raw: z.input<typeof decideSchema>) {
  const input = decideSchema.parse(raw);
  if (canApproveSignupAlone(ctx)) {
    const status = await withTenant(tenantOf(ctx), async (tx) => {
      const [a] = await tx.select({ profileType: signupApplications.profileType }).from(signupApplications).where(eq(signupApplications.id, input.id));
      return a?.profileType ?? null;
    });
    if (status === "borrower" || status === "lender") return approveSignupAlone(ctx, input);
  }
  const result = await act(ctx, "signup.review", {}, async (tx) => {
    const app = await loadSubmitted(tx, input.id);
    if (app.userId === ctx.principal.userId) throw new DomainError("SOD", "You cannot review your own sign-up");
    await tx.update(signupApplications).set({ reviewerId: ctx.principal.userId, decisionReason: input.reason, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(signupApplications.id, app.id));
    if (app.profileType === "partner") {
      const done = await provisionTx(tx, ctx, app);
      return { status: "approved" as const, application: done };
    }
    const cr = await createChangeRequestTx(tx, ctx, {
      type: "signup.approve",
      summary: `Approve ${app.orgName} (${SIGNUP_PROFILES[app.profileType].label.toLowerCase()} self sign-up) and make ${app.email} its admin`,
      payload: { applicationId: app.id },
      reason: input.reason,
      targetUserId: app.userId,
    });
    await tx.update(signupApplications).set({ status: "approval_pending", changeRequestId: cr.id, updatedAt: new Date() }).where(eq(signupApplications.id, app.id));
    await writeAudit(tx, actorOf(ctx), { action: "signup.approval_proposed", entityType: "signup_application", entityId: app.id, after: { changeRequestId: cr.id } });
    return { status: "approval_pending" as const, changeRequestId: cr.id };
  });
  if (result.status === "approved") await emailDecision(result.application, true);
  return result;
}

registerChangeType("signup.approve", {
  maker: "signup.review",
  apply: async (tx, payload: { applicationId: string }, _cr, ctx) => {
    const [app] = await tx.select().from(signupApplications).where(eq(signupApplications.id, payload.applicationId)).for("update");
    if (!app || app.status !== "approval_pending") throw new DomainError("NOT_PENDING", "This sign-up is no longer waiting for approval");
    const done = await provisionTx(tx, ctx, app);
    // As with privileged invitations, the message goes from inside the approval; a mail failure must not undo it.
    await emailDecision(done, true).catch(() => undefined);
    return { orgId: done.orgId };
  },
  onReject: async (tx, payload: { applicationId: string }, _cr, ctx) => {
    // The checker disagreed: back to the queue for another look.
    await tx.update(signupApplications).set({ status: "submitted", changeRequestId: null, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(and(eq(signupApplications.id, payload.applicationId), eq(signupApplications.status, "approval_pending")));
    await writeAudit(tx, actorOf(ctx), { action: "signup.approval_returned", entityType: "signup_application", entityId: payload.applicationId });
  },
});

/** A reviewer turns the sign-up down with a reason the applicant will see. */
export async function rejectSignup(ctx: RequestContext, raw: z.input<typeof decideSchema>) {
  const input = decideSchema.parse(raw);
  const app = await act(ctx, "signup.review", {}, async (tx) => {
    const a = await loadSubmitted(tx, input.id);
    if (a.userId === ctx.principal.userId) throw new DomainError("SOD", "You cannot review your own sign-up");
    const [after] = await tx
      .update(signupApplications)
      .set({ status: "rejected", reviewerId: ctx.principal.userId, decisionReason: input.reason, decidedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId, version: a.version + 1 })
      .where(eq(signupApplications.id, a.id))
      .returning();
    await writeAudit(tx, actorOf(ctx), { action: "signup.rejected", entityType: "signup_application", entityId: a.id, after: { reason: input.reason } });
    return after!;
  });
  await emailDecision(app, false, input.reason);
  return app;
}
