import { and, desc, eq, inArray, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import { authUser, dataRequests, deals, devOutbox, leads, legalHolds, organizations, SYSTEM_CONTEXT, vendors, withTenant, workflowInstances, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { notifyRole, raiseException } from "../controls/exceptions";
import { defineJob } from "../jobs/runner";
import { EXIT_STATES } from "../workflow/definition";

const SYSTEM = { userId: null, orgId: null };
const DAY = 86_400_000;
export const RETENTION_PLACEHOLDER = "(removed under the retention policy)";

type RetentionRules = { rejected_lead_contact_months: number; closed_deal_record_years: number; data_request_days: number };
export type PlatformTerms = { version: string; title: string; body: string };
export type GrievanceOfficer = { name: string; email: string; escalation: string };

async function configValue<T>(tx: Tx, key: string): Promise<T> {
  const v = await getEffectiveConfigTx(tx, key);
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === key)!.initial) as T;
}

export const grievanceOfficerTx = (tx: Tx) => configValue<GrievanceOfficer>(tx, "compliance.grievance_officer");

/** The lines every complaint and data-rights acknowledgement carries (role review REG-3). */
export function officerLines(o: GrievanceOfficer) {
  return `Your grievance redressal officer is ${o.name} (${o.email}). ${o.escalation}`;
}

async function mailUser(tx: Tx, userId: string, subject: string, body: string) {
  const [u] = await withTenant(SYSTEM_CONTEXT, (t) => t.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, userId)));
  if (u) await tx.insert(devOutbox).values({ channel: "email", recipient: u.email.toLowerCase(), subject, body });
}

export async function acknowledgeComplaint(tx: Tx, userId: string, ref: string, dueAt: Date) {
  const o = await withTenant(SYSTEM_CONTEXT, (t) => grievanceOfficerTx(t));
  await mailUser(tx, userId, `We received your complaint ${ref}`, `Your complaint has the reference ${ref}. Our compliance team, not your relationship manager, handles it, and you will have a written answer by ${dueAt.toISOString().slice(0, 10)}. ${officerLines(o)}`);
}

// ---------------------------------------------------------------- platform terms (LEG-6)

/** The current platform terms, and the version this person last accepted. */
export async function termsStatus(userId: string) {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const current = await configValue<PlatformTerms>(tx, "platform.terms");
    const [u] = await tx.select({ version: authUser.termsVersion, at: authUser.termsAcceptedAt }).from(authUser).where(eq(authUser.id, userId));
    return { current, acceptedVersion: u?.version ?? null, acceptedAt: u?.at ?? null, due: (u?.version ?? null) !== current.version };
  });
}

/** Records that a person accepted the version of the terms they were shown. They press the button themselves. */
export async function acceptPlatformTerms(input: { userId: string; version: string; ip?: string | null; userAgent?: string | null }) {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const current = await configValue<PlatformTerms>(tx, "platform.terms");
    if (input.version !== current.version) throw new DomainError("STALE_TERMS", "The terms changed while you were reading them. Read the new version and accept again.");
    const at = new Date();
    await tx.update(authUser).set({ termsVersion: current.version, termsAcceptedAt: at }).where(eq(authUser.id, input.userId));
    await writeAudit(tx, { userId: input.userId, orgId: null, ip: input.ip ?? null, userAgent: input.userAgent ?? null }, { action: "user.terms_accepted", entityType: "user", entityId: input.userId, after: { version: current.version, at: at.toISOString() } });
    return { version: current.version, at };
  });
}

// ---------------------------------------------------------------- data-rights requests (CMP-2, BOR-4)

const KINDS = ["access", "correction", "erasure", "nomination"] as const;
export const DATA_REQUEST_KINDS: Record<(typeof KINDS)[number], string> = {
  access: "See the personal data you hold on me",
  correction: "Correct my personal data",
  erasure: "Erase my personal data",
  nomination: "Nominate someone to act for me",
};
const raiseSchema = z.object({ kind: z.enum(KINDS), details: z.string().trim().min(20, "Say whose data and what you want done, in at least 20 characters").max(4000) });

export async function raiseDataRequest(ctx: RequestContext, raw: z.input<typeof raiseSchema>) {
  const input = raiseSchema.parse(raw);
  const r = await withTenant(SYSTEM_CONTEXT, (tx) => configValue<RetentionRules>(tx, "compliance.data_retention"));
  return act(ctx, "grievance.raise", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const ref = `DR-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    const dueAt = new Date(Date.now() + r.data_request_days * DAY);
    const [d] = await tx.insert(dataRequests).values({ ref, orgId: ctx.principal.activeOrgId, raisedBy: ctx.principal.userId, kind: input.kind, details: input.details, dueAt }).returning();
    await notifyRole(tx, "risk_compliance", `New data-rights request ${ref}`, `A request to ${input.kind === "nomination" ? "nominate a representative" : `${input.kind === "access" ? "see" : input.kind === "correction" ? "correct" : "erase"} personal data`} was raised. It is due within ${r.data_request_days} days.`);
    const o = await withTenant(SYSTEM_CONTEXT, (t) => grievanceOfficerTx(t));
    await mailUser(tx, ctx.principal.userId, `We received your data request ${ref}`, `Your request has the reference ${ref}. You will have an answer by ${dueAt.toISOString().slice(0, 10)}. Some records, such as signed agreements and the audit log, must be kept by law even after an erasure request; if so, we will tell you which and why. ${officerLines(o)}`);
    await writeAudit(tx, actorOf(ctx), { action: "data_request.raised", entityType: "data_request", entityId: d!.id, after: { ref, kind: input.kind } });
    return d!;
  });
}

const updateSchema = z.object({ requestId: z.string().uuid(), status: z.enum(["in_progress", "completed", "refused"]), response: z.string().trim().max(4000).optional() });

export async function updateDataRequest(ctx: RequestContext, raw: z.input<typeof updateSchema>) {
  const input = updateSchema.parse(raw);
  if (input.status !== "in_progress" && (input.response ?? "").length < 20) throw new DomainError("REASON_REQUIRED", "Write the answer sent to the person (at least 20 characters). For a refusal, give the legal reason.");
  return act(ctx, "grievance.manage", {}, async (tx) => {
    const [d] = await tx.select().from(dataRequests).where(eq(dataRequests.id, input.requestId)).for("update");
    if (!d) throw new DomainError("NOT_FOUND", "No such request");
    if (d.status === "completed" || d.status === "refused") throw new DomainError("CLOSED", "This request is closed");
    const done = input.status !== "in_progress";
    await tx.update(dataRequests).set({ status: input.status, ...(done ? { response: input.response!, handledBy: ctx.principal.userId, handledAt: new Date() } : {}) }).where(eq(dataRequests.id, d.id));
    if (done) await mailUser(tx, d.raisedBy, `Your data request ${d.ref} is ${input.status === "completed" ? "complete" : "answered"}`, input.response!);
    await writeAudit(tx, actorOf(ctx), { action: `data_request.${input.status}`, entityType: "data_request", entityId: d.id, before: { status: d.status }, after: { ref: d.ref, status: input.status } });
    return { ok: true };
  });
}

export async function myDataRequests(ctx: RequestContext) {
  return read(ctx, "grievance.raise", (tx) => tx.select().from(dataRequests).where(eq(dataRequests.orgId, ctx.principal.activeOrgId)).orderBy(desc(dataRequests.createdAt)));
}

export async function dataRequestsTx(tx: Tx) {
  return tx.select({ d: dataRequests, org: organizations.name }).from(dataRequests).innerJoin(organizations, eq(organizations.id, dataRequests.orgId)).orderBy(desc(dataRequests.createdAt));
}

// ---------------------------------------------------------------- legal holds (LEG-4)

const holdSchema = z.object({ entityType: z.enum(["deal", "borrower", "lead"]), entityId: z.string().uuid(), reason: z.string().trim().min(20, "Say why the records must be kept (at least 20 characters)").max(2000) });

export async function placeLegalHold(ctx: RequestContext, raw: z.input<typeof holdSchema>) {
  const input = holdSchema.parse(raw);
  return act(ctx, "legal_hold.manage", {}, async (tx) => {
    const [existing] = await tx.select().from(legalHolds).where(and(eq(legalHolds.entityType, input.entityType), eq(legalHolds.entityId, input.entityId), isNull(legalHolds.releasedAt)));
    if (existing) throw new DomainError("ALREADY_HELD", "A legal hold already stands on these records");
    const [h] = await tx.insert(legalHolds).values({ ...input, placedBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "legal_hold.placed", entityType: input.entityType, entityId: input.entityId, after: { holdId: h!.id, reason: input.reason } });
    return h!;
  });
}

export async function releaseLegalHold(ctx: RequestContext, input: { holdId: string; note: string }) {
  const note = (input.note ?? "").trim();
  if (note.length < 20) throw new DomainError("REASON_REQUIRED", "Say why the hold can end (at least 20 characters)");
  return act(ctx, "legal_hold.manage", {}, async (tx) => {
    const [h] = await tx.select().from(legalHolds).where(eq(legalHolds.id, input.holdId)).for("update");
    if (!h || h.releasedAt) throw new DomainError("NOT_FOUND", "No standing hold");
    if (h.placedBy === ctx.principal.userId) throw new DomainError("SOD_VIOLATION", "Someone other than the person who placed the hold must release it");
    await tx.update(legalHolds).set({ releasedBy: ctx.principal.userId, releasedAt: new Date(), releaseNote: note }).where(eq(legalHolds.id, h.id));
    await writeAudit(tx, actorOf(ctx), { action: "legal_hold.released", entityType: h.entityType, entityId: h.entityId, after: { holdId: h.id, note } });
    return { ok: true };
  });
}

export async function legalHoldsTx(tx: Tx) {
  return tx.select().from(legalHolds).where(isNull(legalHolds.releasedAt)).orderBy(desc(legalHolds.placedAt));
}

// ---------------------------------------------------------------- retention job (CMP-1)

/**
 * Removes the contact details of rejected leads past their retention period, lists closed deals whose
 * record period has ended for a person to review (nothing is deleted automatically: signed agreements,
 * credit decisions and the audit log may have to be kept), and escalates late data-rights requests.
 * Anything under a legal hold is skipped.
 */
export async function dataRetentionTx(tx: Tx, now = new Date()) {
  const r = await configValue<RetentionRules>(tx, "compliance.data_retention");
  const held = await tx.select({ type: legalHolds.entityType, id: legalHolds.entityId }).from(legalHolds).where(isNull(legalHolds.releasedAt));
  const heldIds = (type: string) => held.filter((h) => h.type === type).map((h) => h.id);

  const leadCutoff = new Date(now.getTime());
  leadCutoff.setUTCMonth(leadCutoff.getUTCMonth() - r.rejected_lead_contact_months);
  const heldLeads = heldIds("lead");
  const oldLeads = await tx
    .select({ id: leads.id, code: leads.code })
    .from(leads)
    .where(and(eq(leads.status, "rejected"), lt(leads.updatedAt, leadCutoff), ne(leads.contactName, RETENTION_PLACEHOLDER)));
  const toClear = oldLeads.filter((l) => !heldLeads.includes(l.id));
  if (toClear.length) {
    await tx.update(leads).set({ contactName: RETENTION_PLACEHOLDER, contactEmail: null, contactPhoneEnc: null, contactPhoneHash: null }).where(inArray(leads.id, toClear.map((l) => l.id)));
  }

  const dealCutoff = new Date(now.getTime());
  dealCutoff.setUTCFullYear(dealCutoff.getUTCFullYear() - r.closed_deal_record_years);
  const heldDeals = heldIds("deal");
  const heldBorrowers = heldIds("borrower");
  const closed = await tx
    .select({ id: deals.id, code: deals.code, borrowerOrgId: deals.borrowerOrgId })
    .from(deals)
    .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
    .where(and(inArray(workflowInstances.state, [...EXIT_STATES]), lt(workflowInstances.stateEnteredAt, dealCutoff)));
  const dueForReview = closed.filter((d) => !heldDeals.includes(d.id) && !heldBorrowers.includes(d.borrowerOrgId));
  if (dueForReview.length) {
    await raiseException(tx, SYSTEM, { code: "RETENTION_REVIEW", severity: "medium", title: `${dueForReview.length} closed deal record(s) are past the retention period and need a review`, entityType: "deal", entityId: dueForReview[0]!.id, ownerRole: "risk_compliance", dedupeKey: `retention:${now.toISOString().slice(0, 7)}` });
  }

  const late = await tx.select().from(dataRequests).where(and(inArray(dataRequests.status, ["open", "in_progress"]), lt(dataRequests.dueAt, now), isNull(dataRequests.escalatedAt)));
  for (const d of late) {
    await tx.update(dataRequests).set({ escalatedAt: now }).where(eq(dataRequests.id, d.id));
    await raiseException(tx, SYSTEM, { code: "DATA_REQUEST_OVERDUE", severity: "high", title: `Data-rights request ${d.ref} is past its time limit`, entityType: "data_request", entityId: d.id, ownerRole: "risk_compliance", dedupeKey: `data_request:${d.id}` });
  }

  const detail = { leadContactsRemoved: toClear.length, leadsHeld: oldLeads.length - toClear.length, closedDealsForReview: dueForReview.length, closedDealsHeld: closed.length - dueForReview.length, dataRequestsEscalated: late.length };
  await writeAudit(tx, SYSTEM, { action: "data.retention_run", entityType: "job", entityId: null, after: { ...detail, removedLeadCodes: toClear.map((l) => l.code) } });
  return detail;
}

defineJob("data.retention", "Remove rejected leads' contact details after the retention period, list closed deals due for a records review, escalate late data-rights requests; skips legal holds (CMP-1)", (tx) => dataRetentionTx(tx));

// ---------------------------------------------------------------- vendor register (REG-6)

/** The vendors and processors the PoC actually runs on, plus the ones the production plan needs. Facts only; reviews are for compliance to record. */
export const VENDOR_SEED = [
  { name: "Vercel", service: "Hosting of the web application and its scheduled jobs", dataHeld: "All application traffic, including borrower and lender data in transit; server logs", dataLocation: "United States (region iad1)", criticality: "high", status: "in_use" },
  { name: "Neon", service: "Managed PostgreSQL database", dataHeld: "All stored application data, including uploaded files in the proof of concept", dataLocation: "United States (AWS us-east)", criticality: "high", status: "in_use" },
  { name: "GitHub", service: "Source code and automated checks", dataHeld: "Source code and synthetic test data; no borrower data", dataLocation: "United States", criticality: "medium", status: "in_use" },
  { name: "Identity and KYC checks (vendor to be chosen)", service: "PAN, Aadhaar-based identity and director checks", dataHeld: "Identity details of promoters, directors and guarantors", dataLocation: "To be confirmed (must be India)", criticality: "high", status: "planned" },
  { name: "GST, bank statement and bureau data (vendor to be chosen)", service: "Account aggregator, GST returns and credit bureau pulls", dataHeld: "Borrower financial data, with consent", dataLocation: "To be confirmed (must be India)", criticality: "high", status: "planned" },
  { name: "E-signature (vendor to be chosen)", service: "Aadhaar e-sign or DSC for mandates, NDAs and term sheets", dataHeld: "Signatory identity and signed documents", dataLocation: "To be confirmed (must be India)", criticality: "high", status: "planned" },
] as const;

export async function listVendors(ctx: RequestContext) {
  return read(ctx, "control.view", (tx) => tx.select().from(vendors).orderBy(vendors.status, vendors.name));
}

const vendorSchema = z.object({
  vendorId: z.string().uuid(),
  dueDiligence: z.enum(["not_started", "in_progress", "done"]),
  contractSigned: z.boolean(),
  dpaSigned: z.boolean(),
  lastReviewedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  nextReviewOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(2000).optional(),
});

/** Compliance records a vendor's due diligence; "done" needs a review date and a note of what was checked. */
export async function reviewVendor(ctx: RequestContext, raw: z.input<typeof vendorSchema>) {
  const input = vendorSchema.parse(raw);
  if (input.dueDiligence === "done" && (!input.lastReviewedOn || (input.notes ?? "").length < 20)) throw new DomainError("REASON_REQUIRED", "Give the review date and what was checked (at least 20 characters) to mark due diligence done");
  return act(ctx, "control.manage", {}, async (tx) => {
    const [before] = await tx.select().from(vendors).where(eq(vendors.id, input.vendorId)).for("update");
    if (!before) throw new DomainError("NOT_FOUND", "No such vendor");
    const values = { dueDiligence: input.dueDiligence, contractSigned: input.contractSigned, dpaSigned: input.dpaSigned, lastReviewedOn: input.lastReviewedOn ?? before.lastReviewedOn, nextReviewOn: input.nextReviewOn ?? before.nextReviewOn, notes: input.notes ?? before.notes, updatedBy: ctx.principal.userId, updatedAt: new Date() };
    await tx.update(vendors).set(values).where(eq(vendors.id, before.id));
    await writeAudit(tx, actorOf(ctx), { action: "vendor.reviewed", entityType: "vendor", entityId: before.id, before: { dueDiligence: before.dueDiligence, contractSigned: before.contractSigned, dpaSigned: before.dpaSigned }, after: { dueDiligence: values.dueDiligence, contractSigned: values.contractSigned, dpaSigned: values.dpaSigned } });
    return { ok: true };
  });
}
