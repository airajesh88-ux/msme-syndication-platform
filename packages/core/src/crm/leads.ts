import { aliasedTable, and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import { activities, authUser, deals, leads, organizations, referralPartners, tasks, withTenant, SYSTEM_CONTEXT, type Tx } from "@msme/db";
import { getFieldCrypto } from "../adapters";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { createDealTx, LOAN_TYPES, transitionDeal } from "../workflow/deals";

export const TURNOVER_BANDS = ["Under ₹5 crore", "₹5–25 crore", "₹25–100 crore", "₹100–250 crore", "Over ₹250 crore"] as const;
export const ACTIVITY_KINDS = ["call", "meeting", "email", "note"] as const;

export interface Checklist {
  min_amount_paise: string;
  max_amount_paise: string;
  sectors: string[];
  items: { key: string; question: string; required: boolean }[];
}

export async function qualificationChecklist(tx: Tx): Promise<Checklist> {
  const v = await getEffectiveConfigTx(tx, "credit.qualification_checklist");
  return (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "credit.qualification_checklist")!.initial) as Checklist;
}

export async function nextLeadCode(tx: Tx) {
  const r = await tx.execute<{ n: string }>(sql`select nextval('lead_code_seq')::text as n`);
  return `LD-${r.rows[0]!.n.padStart(4, "0")}`;
}

const leadSchema = z.object({
  companyName: z.string().trim().min(2).max(160),
  contactName: z.string().trim().min(2).max(120),
  contactEmail: z.union([z.literal(""), z.string().trim().email()]).optional(),
  contactPhone: z.union([z.literal(""), z.string().trim().regex(/^\+?[0-9 ]{10,15}$/, "Phone: 10 to 15 digits")]).optional(),
  city: z.string().trim().max(80).optional(),
  sector: z.string().trim().min(2).max(80),
  turnoverBand: z.enum(TURNOVER_BANDS),
  requestedAmountRupees: z.coerce.number().int().min(100_000, "At least ₹1,00,000").max(10_000_000_000),
  purpose: z.string().trim().max(1000).optional(),
});

async function leadValues(input: z.output<typeof leadSchema>) {
  const phone = input.contactPhone ? input.contactPhone.replace(/\s/g, "") : "";
  const crypto = phone ? getFieldCrypto() : null;
  return {
    companyName: input.companyName,
    contactName: input.contactName,
    contactEmail: input.contactEmail || null,
    contactPhoneEnc: phone ? await crypto!.encrypt(phone) : null,
    contactPhoneHash: phone ? crypto!.lookupHash(phone) : null,
    city: input.city || null,
    sector: input.sector,
    turnoverBand: input.turnoverBand,
    requestedAmountPaise: BigInt(input.requestedAmountRupees) * 100n,
    purpose: input.purpose || null,
  };
}

/** Company names compared without case, punctuation, "(synthetic)" or words like "Pvt Ltd". */
export function normaliseCompanyName(name: string) {
  return name
    .toLowerCase()
    .replace(/\(synthetic\)/g, "")
    .replace(/\b(pvt|private|ltd|limited|llp|the|and|co|company|industries|inc)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}
const NORMALISED_SQL = sql.raw(`regexp_replace(regexp_replace(regexp_replace(lower(company_name), '\\(synthetic\\)', '', 'g'), '\\m(pvt|private|ltd|limited|llp|the|and|co|company|industries|inc)\\M', '', 'g'), '[^a-z0-9]', '', 'g')`);

/**
 * The same company in the pipeline twice means double work and a fee dispute between partners
 * (role review OPS-4, SALES-1). Looks across every lead, whoever owns or referred it, so it runs
 * as the platform; it returns only the existing lead's code and status, never its details.
 */
async function assertNotDuplicateLead(input: { companyName: string }, blockConverted: boolean) {
  const norm = normaliseCompanyName(input.companyName);
  if (norm.length < 3) return;
  const blocking = blockConverted ? sql`status <> 'rejected'` : sql`status not in ('rejected', 'converted')`;
  const rows = await withTenant(SYSTEM_CONTEXT, async (tx) =>
    (await tx.execute(sql`select code, status from leads where ${blocking} and ${NORMALISED_SQL} = ${norm} limit 1`)).rows as { code: string; status: string }[],
  );
  if (rows[0]) throw new DomainError("DUPLICATE", `This company is already in the pipeline as lead ${rows[0].code} (${rows[0].status.replace(/_/g, " ")}); ask the relationship team before adding it again`);
}

/** A lead entered by a relationship manager, who owns it. */
export async function createLead(ctx: RequestContext, raw: z.input<typeof leadSchema>) {
  const input = leadSchema.parse(raw);
  const values = await leadValues(input);
  await assertNotDuplicateLead(input, false);
  return act(ctx, "lead.manage", {}, async (tx) => {
    const code = await nextLeadCode(tx);
    const [lead] = await tx.insert(leads).values({ ...values, code, source: "direct", ownerUserId: ctx.principal.userId, createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "lead.created", entityType: "lead", entityId: lead!.id, after: { code, companyName: lead!.companyName, source: "direct" } });
    return lead!;
  });
}

/** A lead referred by a partner. It waits for a relationship manager to take it. */
export async function referLead(ctx: RequestContext, raw: z.input<typeof leadSchema> & { consent?: boolean }) {
  if (raw.consent !== true) throw new DomainError("CONSENT", "Confirm the business agreed to be contacted");
  const input = leadSchema.parse(raw);
  const values = await leadValues(input);
  // A company already referred, or already a client, cannot be referred again by another partner.
  await assertNotDuplicateLead(input, true);
  return act(ctx, "lead.refer", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [partner] = await tx.select().from(referralPartners).where(eq(referralPartners.orgId, ctx.principal.activeOrgId));
    if (!partner) throw new DomainError("NOT_PARTNER", "Your organisation is not set up as a referral partner yet");
    if (partner.status !== "active") throw new DomainError("NOT_ACTIVE", partner.status === "pending_agreement" ? "Accept your referral agreement first" : "Referrals are paused for your organisation");
    const code = await nextLeadCode(tx);
    const [lead] = await tx
      .insert(leads)
      .values({ ...values, code, source: "partner", partnerId: partner.id, partnerOrgId: partner.orgId, createdBy: ctx.principal.userId })
      .returning({ id: leads.id, code: leads.code });
    await writeAudit(tx, actorOf(ctx), { action: "lead.referred", entityType: "lead", entityId: lead!.id, after: { code, companyName: input.companyName, partnerCode: partner.code } });
    return lead!;
  });
}

const owner = aliasedTable(authUser, "owner");

export async function listLeads(ctx: RequestContext, filter: { status?: string; mine?: boolean } = {}) {
  return read(ctx, "lead.manage", async (tx) =>
    tx
      .select({
        id: leads.id,
        code: leads.code,
        companyName: leads.companyName,
        sector: leads.sector,
        status: leads.status,
        source: leads.source,
        requestedAmountPaise: leads.requestedAmountPaise,
        createdAt: leads.createdAt,
        ownerUserId: leads.ownerUserId,
        ownerName: owner.name,
        partnerCode: referralPartners.code,
        partnerName: organizations.name,
      })
      .from(leads)
      .leftJoin(owner, eq(owner.id, leads.ownerUserId))
      .leftJoin(referralPartners, eq(referralPartners.id, leads.partnerId))
      .leftJoin(organizations, eq(organizations.id, leads.partnerOrgId))
      .where(
        and(
          filter.status ? eq(leads.status, filter.status) : undefined,
          filter.mine ? eq(leads.ownerUserId, ctx.principal.userId) : undefined,
        ),
      )
      .orderBy(desc(leads.createdAt))
      .limit(300),
  );
}

export async function getLead(ctx: RequestContext, id: string) {
  return read(ctx, "lead.manage", async (tx) => {
    const [row] = await tx
      .select({ lead: leads, ownerName: owner.name, partnerCode: referralPartners.code, partnerName: organizations.name })
      .from(leads)
      .leftJoin(owner, eq(owner.id, leads.ownerUserId))
      .leftJoin(referralPartners, eq(referralPartners.id, leads.partnerId))
      .leftJoin(organizations, eq(organizations.id, leads.partnerOrgId))
      .where(eq(leads.id, id));
    if (!row) throw new DomainError("NOT_FOUND", "Lead not found");
    const author = aliasedTable(authUser, "author");
    const acts = await tx
      .select({ a: activities, author: author.name })
      .from(activities)
      .leftJoin(author, eq(author.id, activities.createdBy))
      .where(eq(activities.leadId, id))
      .orderBy(desc(activities.occurredAt));
    const checklist = await qualificationChecklist(tx);
    const phone = row.lead.contactPhoneEnc ? await getFieldCrypto().decrypt(row.lead.contactPhoneEnc) : null;
    const borrowers = await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(and(eq(organizations.type, "borrower"), eq(organizations.status, "active")));
    const deal = row.lead.dealId ? (await tx.select({ id: deals.id, code: deals.code }).from(deals).where(eq(deals.id, row.lead.dealId)))[0] ?? null : null;
    return { ...row, phone, activities: acts, checklist, borrowers, deal };
  });
}

async function ownLeadForUpdate(ctx: RequestContext, tx: Tx, id: string) {
  const [l] = await tx.select().from(leads).where(eq(leads.id, id)).for("update");
  if (!l) throw new DomainError("NOT_FOUND", "Lead not found");
  if (l.ownerUserId !== ctx.principal.userId) throw new DomainError("NOT_OWNER", l.ownerUserId ? "Another relationship manager owns this lead" : "Take this lead first");
  if (l.status === "converted" || l.status === "rejected") throw new DomainError("CLOSED", "This lead is closed");
  return l;
}

export async function takeLead(ctx: RequestContext, id: string) {
  return act(ctx, "lead.manage", {}, async (tx) => {
    const [l] = await tx.select().from(leads).where(eq(leads.id, id)).for("update");
    if (!l) throw new DomainError("NOT_FOUND", "Lead not found");
    if (l.ownerUserId) throw new DomainError("TAKEN", l.ownerUserId === ctx.principal.userId ? "This lead is already yours" : "Another relationship manager owns this lead");
    await tx.update(leads).set({ ownerUserId: ctx.principal.userId, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(leads.id, id));
    await writeAudit(tx, actorOf(ctx), { action: "lead.taken", entityType: "lead", entityId: id });
    return { ok: true };
  });
}

const activitySchema = z.object({
  leadId: z.string().uuid(),
  kind: z.enum(ACTIVITY_KINDS),
  summary: z.string().trim().min(3).max(2000),
  isPrivate: z.boolean().default(false),
  /** A follow-up date: the RM gets a task for it, due that morning (role review SALES-3). */
  nextActionOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-10").optional(),
});

export const LOST_REASONS = {
  not_eligible: "Outside our lending criteria",
  lost_to_bank: "Went with their existing bank",
  lost_to_competitor: "Went with another arranger",
  no_response: "Stopped responding",
  withdrew: "Decided not to borrow",
  other: "Something else",
} as const;
export type LostReason = keyof typeof LOST_REASONS;

export async function addActivity(ctx: RequestContext, raw: z.input<typeof activitySchema>) {
  const input = activitySchema.parse(raw);
  return act(ctx, "lead.manage", {}, async (tx) => {
    const l = await ownLeadForUpdate(ctx, tx, input.leadId);
    const [a] = await tx.insert(activities).values({ leadId: l.id, kind: input.kind, summary: input.summary, isPrivate: input.isPrivate, createdBy: ctx.principal.userId }).returning();
    if (input.nextActionOn) {
      const due = new Date(`${input.nextActionOn}T03:30:00Z`); // 9 AM in India
      if (Number.isNaN(due.getTime()) || input.nextActionOn < new Date().toISOString().slice(0, 10)) throw new DomainError("BAD_DATE", "Pick a follow-up date from today on");
      await tx.insert(tasks).values({ orgId: ctx.principal.activeOrgId, title: input.summary.slice(0, 200), description: `Follow up on lead ${l.code} (${l.companyName})`, assigneeRole: "relationship_manager", assigneeUserId: ctx.principal.userId, dueAt: due, href: `/staff/leads/${l.id}`, templateKey: "lead_follow_up", createdBy: ctx.principal.userId });
    }
    if (l.status === "new") await tx.update(leads).set({ status: "contacted", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(leads.id, l.id));
    // Private notes stay out of the shared audit details too.
    await writeAudit(tx, actorOf(ctx), { action: "lead.activity_added", entityType: "lead", entityId: l.id, after: { kind: input.kind, private: input.isPrivate, summary: input.isPrivate ? "[private]" : input.summary } });
    return a!;
  });
}

const qualifySchema = z.object({
  leadId: z.string().uuid(),
  answers: z.record(z.string(), z.boolean()),
  note: z.string().trim().max(2000).optional(),
});

/** Scores the lead against the credit policy checklist. All required items, the amount range and the sector must pass. */
export async function saveQualification(ctx: RequestContext, raw: z.input<typeof qualifySchema>) {
  const input = qualifySchema.parse(raw);
  return act(ctx, "lead.manage", {}, async (tx) => {
    const l = await ownLeadForUpdate(ctx, tx, input.leadId);
    const c = await qualificationChecklist(tx);
    const failures: string[] = [];
    for (const item of c.items) if (item.required && input.answers[item.key] !== true) failures.push(item.question);
    if (l.requestedAmountPaise < BigInt(c.min_amount_paise) || l.requestedAmountPaise > BigInt(c.max_amount_paise)) {
      failures.push(`Amount between ₹${(BigInt(c.min_amount_paise) / 100n).toLocaleString("en-IN")} and ₹${(BigInt(c.max_amount_paise) / 100n).toLocaleString("en-IN")}`);
    }
    if (!c.sectors.includes(l.sector)) failures.push(`Sector is one of: ${c.sectors.join(", ")}`);
    const passed = failures.length === 0;
    const now = new Date();
    await tx
      .update(leads)
      .set({
        qualification: { answers: input.answers, note: input.note ?? null, failures, checkedAt: now.toISOString(), checkedBy: ctx.principal.userId },
        status: passed ? "qualified" : "contacted",
        qualifiedAt: passed ? now : null,
        qualifiedBy: passed ? ctx.principal.userId : null,
        updatedAt: now,
        updatedBy: ctx.principal.userId,
      })
      .where(eq(leads.id, l.id));
    await writeAudit(tx, actorOf(ctx), { action: passed ? "lead.qualified" : "lead.qualification_failed", entityType: "lead", entityId: l.id, after: { failures } });
    return { passed, failures };
  });
}

export async function rejectLead(ctx: RequestContext, raw: { leadId: string; reason: string; category?: LostReason }) {
  if ((raw.reason ?? "").trim().length < 5) throw new DomainError("REASON_REQUIRED", "Write a reason of at least 5 characters");
  const category: LostReason = raw.category ?? "other";
  if (!(category in LOST_REASONS)) throw new DomainError("INVALID", "Pick why the lead was lost");
  return act(ctx, "lead.manage", {}, async (tx) => {
    const l = await ownLeadForUpdate(ctx, tx, raw.leadId);
    await tx.update(leads).set({ status: "rejected", rejectedReason: raw.reason.trim(), rejectedCategory: category, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(leads.id, l.id));
    await writeAudit(tx, actorOf(ctx), { action: "lead.rejected", entityType: "lead", entityId: l.id, after: { reason: raw.reason.trim(), category } });
    return { ok: true };
  });
}

const convertSchema = z.object({
  leadId: z.string().uuid(),
  borrowerOrgId: z.string().uuid().optional(),
  newBorrowerName: z.string().trim().min(3).max(160).optional(),
  dealName: z.string().trim().min(3).max(120),
  loanType: z.enum(LOAN_TYPES),
});

/**
 * Turns a qualified lead into a deal: an existing borrower organisation or a new synthetic one,
 * the deal at its first stage with qualification recorded, then moved to "Qualified".
 */
export async function convertLead(ctx: RequestContext, raw: z.input<typeof convertSchema>) {
  const input = convertSchema.parse(raw);
  if (!input.borrowerOrgId && !input.newBorrowerName) throw new DomainError("INVALID", "Choose the borrower or name a new one");
  const deal = await act(ctx, "deal.create", {}, async (tx) => {
    const l = await ownLeadForUpdate(ctx, tx, input.leadId);
    if (l.status !== "qualified") throw new DomainError("NOT_QUALIFIED", "Qualify the lead against the checklist first");
    let borrowerOrgId = input.borrowerOrgId;
    if (!borrowerOrgId) {
      const [dupe] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, input.newBorrowerName!));
      if (dupe) throw new DomainError("DUPLICATE", "A borrower with that name already exists; choose it from the list");
      const [org] = await tx.insert(organizations).values({ type: "borrower", name: input.newBorrowerName!, isSynthetic: true, createdBy: ctx.principal.userId }).returning();
      await writeAudit(tx, actorOf(ctx), { action: "org.created", entityType: "organization", entityId: org!.id, after: { name: org!.name, type: "borrower", fromLead: l.code } });
      borrowerOrgId = org!.id;
    }
    const d = await createDealTx(tx, ctx, { name: input.dealName, borrowerOrgId, amountRupees: Number(l.requestedAmountPaise / 100n), loanType: input.loanType }, { leadCode: l.code });
    // Qualification happened in the CRM, so the deal's first-stage task is already done.
    await tx
      .update(tasks)
      .set({ status: "done", completedAt: new Date(), completedBy: ctx.principal.userId, completionNote: `Qualified in the CRM as lead ${l.code}`, assigneeUserId: ctx.principal.userId })
      .where(and(eq(tasks.dealId, d.id), eq(tasks.templateKey, "qualify_lead"), eq(tasks.status, "open")));
    await tx.update(leads).set({ status: "converted", dealId: d.id, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(leads.id, l.id));
    await writeAudit(tx, actorOf(ctx), { action: "lead.converted", entityType: "lead", entityId: l.id, after: { dealId: d.id, dealCode: d.code, borrowerOrgId } });
    return d;
  });
  await transitionDeal(ctx, { dealId: deal.id, to: "qualified", reason: "Lead qualified in the CRM" });
  return deal;
}
