import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import {
  agencyAssignments,
  attachments,
  borrowerGroups,
  borrowerProfiles,
  collaterals,
  crossChecks,
  dataPoints,
  dataPulls,
  deals,
  documents,
  documentVersions,
  fieldVisits,
  financialStatements,
  fraudFlags,
  lenderGaps,
  lenderProfileVersions,
  lenders,
  organizations,
  persons,
  pillarAssessments,
  scores,
  slaTimers,
  spreadMappings,
  tasks,
  workflowInstances,
  type Tx,
} from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, logStaffAccess, read, type RequestContext } from "../context";
import { notifyRole } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";
import { ALLOWED_TYPES, getScanner, MAX_UPLOAD_BYTES } from "../documents/service";
import { getStorage } from "../documents/storage";
import { DILIGENCE_ITEMS, SECURITY_TYPES, type LenderProfile } from "../lenders/profile-schema";
import { platformOrgId } from "../workflow/config";
import { computeRatios, LINE_KEYS, readSpreadCsv, type Lines, type Ratios } from "./chart";
import { DEFAULT_PILLARS, type Pillars } from "./pillars";
import { CHALLENGER_SCORECARD, CHAMPION_SCORECARD, scoreWith, type Metric, type Scorecard } from "./scorecard";
import { securityCover } from "./security";

async function cfgValue<T>(tx: Tx, key: string) {
  const v = await getEffectiveConfigTx(tx, key);
  return { value: (v?.value ?? CONFIG_ITEMS.find((c) => c.key === key)!.initial) as T, version: v ?? null };
}

async function dealRow(tx: Tx, dealId: string) {
  const [row] = await tx
    .select({ deal: deals, state: workflowInstances.state })
    .from(deals)
    .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
    .where(eq(deals.id, dealId));
  if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
  return row;
}

// ---------------------------------------------------------------- terms and spreading

const termsSchema = z.object({ dealId: z.string().uuid(), tenorMonths: z.coerce.number().int().min(1).max(360), sector: z.string().trim().min(2).max(80) });
export async function setDealTerms(ctx: RequestContext, raw: z.input<typeof termsSchema>) {
  const input = termsSchema.parse(raw);
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    await tx.update(deals).set({ tenorMonths: input.tenorMonths, sector: input.sector, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(deals.id, deal.id));
    await writeAudit(tx, actorOf(ctx), { action: "deal.terms_set", entityType: "deal", entityId: deal.id, before: { tenorMonths: deal.tenorMonths, sector: deal.sector }, after: { tenorMonths: input.tenorMonths, sector: input.sector } });
    return { ok: true };
  });
}

const fy = z.string().trim().toUpperCase().regex(/^FY\d{4}$/, "Fiscal year like FY2025");
const statementSchema = z.object({ dealId: z.string().uuid(), fiscalYear: fy, linesRupees: z.record(z.string(), z.union([z.string(), z.number()])) });

const toLines = (rupees: Record<string, string | number>): Lines => {
  const out: Lines = {};
  for (const k of LINE_KEYS) {
    const raw = String(rupees[k] ?? "").replace(/[,\s₹]/g, "");
    if (raw === "") continue;
    if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) throw new DomainError("INVALID", `${k}: "${rupees[k]}" is not an amount`);
    out[k] = String(BigInt(Math.round(Number(raw) * 100)));
  }
  return out;
};

async function upsertStatement(tx: Tx, ctx: RequestContext, deal: typeof deals.$inferSelect, fiscalYear: string, lines: Lines, source: "manual" | "mapped") {
  const [existing] = await tx.select().from(financialStatements).where(and(eq(financialStatements.dealId, deal.id), eq(financialStatements.fiscalYear, fiscalYear)));
  if (existing) {
    await tx.update(financialStatements).set({ lines, source, updatedAt: new Date(), updatedBy: ctx.principal.userId, version: existing.version + 1 }).where(eq(financialStatements.id, existing.id));
  } else {
    await tx.insert(financialStatements).values({ orgId: deal.borrowerOrgId, dealId: deal.id, fiscalYear, lines, source, createdBy: ctx.principal.userId });
  }
  await writeAudit(tx, actorOf(ctx), { action: "spread.saved", entityType: "deal", entityId: deal.id, before: existing ? { fiscalYear, lines: existing.lines } : null, after: { fiscalYear, lines, source } });
}

/** An analyst keys in or corrects one year's spread on the standard chart (amounts in rupees). */
export async function saveStatement(ctx: RequestContext, raw: z.input<typeof statementSchema>) {
  const input = statementSchema.parse(raw);
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    await upsertStatement(tx, ctx, deal, input.fiscalYear, toLines(input.linesRupees), "manual");
    return { ok: true };
  });
}

/** Saves how the borrower's labels map to the standard chart ("ignore" skips a line). */
export async function saveMappings(ctx: RequestContext, input: { dealId: string; mappings: { label: string; key: string }[] }) {
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    for (const m of input.mappings) {
      if (m.key !== "ignore" && !(LINE_KEYS as string[]).includes(m.key)) throw new DomainError("INVALID", `"${m.key}" is not a standard line`);
      const label = m.label.trim().toLowerCase();
      if (!label) continue;
      await tx.insert(spreadMappings).values({ orgId: deal.borrowerOrgId, sourceLabel: label, standardKey: m.key, createdBy: ctx.principal.userId }).onConflictDoUpdate({ target: [spreadMappings.orgId, spreadMappings.sourceLabel], set: { standardKey: m.key, updatedAt: new Date(), updatedBy: ctx.principal.userId } });
    }
    await writeAudit(tx, actorOf(ctx), { action: "spread.mappings_saved", entityType: "organization", entityId: deal.borrowerOrgId, after: { count: input.mappings.length } });
    return { ok: true };
  });
}

/** Imports a borrower's statement CSV; unmapped labels come back for mapping and nothing is saved until all are mapped. */
export async function importSpread(ctx: RequestContext, input: { dealId: string; csv: string }) {
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    const rows = await tx.select().from(spreadMappings).where(eq(spreadMappings.orgId, deal.borrowerOrgId));
    const map = new Map<string, string>([...LINE_KEYS.map((k) => [k, k] as [string, string]), ...rows.map((r) => [r.sourceLabel, r.standardKey] as [string, string])]);
    const r = readSpreadCsv(input.csv, map);
    if (r.problems.length && r.years.length === 0) throw new DomainError("UNREADABLE", r.problems[0]!);
    if (r.unmapped.length) return { status: "needs_mapping" as const, unmapped: r.unmapped, problems: r.problems };
    for (const y of r.years) await upsertStatement(tx, ctx, deal, y.fiscalYear, y.lines, "mapped");
    return { status: "saved" as const, years: r.years.map((y) => y.fiscalYear), problems: r.problems };
  });
}

// ---------------------------------------------------------------- pillars

const pillarSchema = z.object({
  dealId: z.string().uuid(),
  pillarKey: z.string(),
  answers: z.record(z.string(), z.object({ answer: z.enum(["yes", "no", "na"]), note: z.string().max(500).optional() })),
  rating: z.coerce.number().int().min(1).max(5),
  note: z.string().max(1000).optional(),
});
export async function savePillar(ctx: RequestContext, raw: z.input<typeof pillarSchema>) {
  const input = pillarSchema.parse(raw);
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    await dealRow(tx, input.dealId);
    const { value: pillars } = await cfgValue<Pillars>(tx, "underwriting.pillars");
    const p = pillars.find((x) => x.key === input.pillarKey);
    if (!p) throw new DomainError("INVALID", "Unknown pillar");
    const missing = p.questions.filter((q) => !input.answers[q.key]);
    if (missing.length) throw new DomainError("INCOMPLETE", `Answer every question: ${missing.map((q) => q.text).join("; ")}`);
    const [existing] = await tx.select().from(pillarAssessments).where(and(eq(pillarAssessments.dealId, input.dealId), eq(pillarAssessments.pillarKey, input.pillarKey)));
    if (existing) await tx.update(pillarAssessments).set({ answers: input.answers, rating: input.rating, note: input.note ?? null, updatedAt: new Date(), updatedBy: ctx.principal.userId, version: existing.version + 1 }).where(eq(pillarAssessments.id, existing.id));
    else await tx.insert(pillarAssessments).values({ dealId: input.dealId, pillarKey: input.pillarKey, answers: input.answers, rating: input.rating, note: input.note ?? null, createdBy: ctx.principal.userId });
    await writeAudit(tx, actorOf(ctx), { action: "pillar.assessed", entityType: "deal", entityId: input.dealId, after: { pillar: input.pillarKey, rating: input.rating } });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- collateral, attachments, field visits

const collateralSchema = z.object({
  dealId: z.string().uuid(),
  securityType: z.enum(Object.keys(SECURITY_TYPES) as [string, ...string[]]),
  description: z.string().trim().min(3).max(300),
  ownerName: z.string().trim().min(2).max(120),
  location: z.string().trim().max(300).optional(),
  marketValueRupees: z.coerce.number().nonnegative(),
  valuedOn: z.string().max(20).optional(),
  encumbrance: z.string().max(300).optional(),
  insurer: z.string().max(120).optional(),
  sumInsuredRupees: z.coerce.number().nonnegative().optional(),
  insuranceExpiry: z.string().max(20).optional(),
});
export async function addCollateral(ctx: RequestContext, raw: z.input<typeof collateralSchema>) {
  const input = collateralSchema.parse(raw);
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    const [c] = await tx
      .insert(collaterals)
      .values({
        orgId: deal.borrowerOrgId, dealId: deal.id, securityType: input.securityType, description: input.description, ownerName: input.ownerName, location: input.location || null,
        marketValuePaise: BigInt(Math.round(input.marketValueRupees * 100)), valuedOn: input.valuedOn || null, encumbrance: input.encumbrance || null, insurer: input.insurer || null,
        sumInsuredPaise: input.sumInsuredRupees !== undefined ? BigInt(Math.round(input.sumInsuredRupees * 100)) : null, insuranceExpiry: input.insuranceExpiry || null, createdBy: ctx.principal.userId,
      })
      .returning();
    await writeAudit(tx, actorOf(ctx), { action: "collateral.added", entityType: "collateral", entityId: c!.id, after: { dealRef: deal.code, type: input.securityType, valuePaise: String(c!.marketValuePaise) } });
    return c!;
  });
}

const fileSchema = z.object({ filename: z.string().min(1).max(200), contentType: z.string(), bytes: z.instanceof(Uint8Array) });
async function storeAttachment(tx: Tx, ctx: RequestContext, input: { dealId: string; kind: "agency_report" | "visit_photo"; file: z.infer<typeof fileSchema>; latitude?: number | null; longitude?: number | null; takenAt?: Date | null }) {
  const f = fileSchema.parse(input.file);
  if (f.bytes.byteLength === 0) throw new DomainError("EMPTY", "The file is empty");
  if (f.bytes.byteLength > MAX_UPLOAD_BYTES) throw new DomainError("TOO_LARGE", "Files can be up to 4 MB in this proof of concept");
  const ext = f.filename.toLowerCase().slice(f.filename.lastIndexOf("."));
  if (!ALLOWED_TYPES[f.contentType]?.includes(ext)) throw new DomainError("BAD_TYPE", "Upload a PDF, PNG, JPG, CSV or XLSX file");
  const scan = await getScanner().scan(f.bytes);
  if (!scan.clean) throw new DomainError("INFECTED", "The file failed the virus scan and was not stored");
  const key = `attachments/${input.dealId}/${crypto.randomUUID()}${ext}`;
  const stored = await getStorage().put(key, f.bytes, { contentType: f.contentType, writeOnce: true });
  const [a] = await tx
    .insert(attachments)
    .values({ orgId: ctx.principal.activeOrgId, dealId: input.dealId, kind: input.kind, storageKey: key, filename: f.filename, contentType: f.contentType, sizeBytes: f.bytes.byteLength, sha256: stored.sha256 ?? createHash("sha256").update(f.bytes).digest("hex"), scanStatus: "clean", latitude: input.latitude ?? null, longitude: input.longitude ?? null, takenAt: input.takenAt ?? null, uploadedBy: ctx.principal.userId })
    .returning();
  return a!;
}

const visitSchema = z.object({
  dealId: z.string().uuid(),
  visitedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  observations: z.string().trim().min(10).max(5000),
  checklist: z.record(z.string(), z.enum(["yes", "no", "na"])),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  photos: z.array(fileSchema.extend({ latitude: z.number().nullable().optional(), longitude: z.number().nullable().optional(), takenAt: z.coerce.date().nullable().optional() })).max(6).default([]),
});
export const VISIT_CHECKLIST = {
  plant_running: "The plant was running during the visit",
  stock_seen: "Stock seen matches the stock statement",
  machinery_seen: "Machinery seen matches the asset list",
  signage: "Name board and address match the records",
  workforce: "Workforce on site matches what was declared",
} as const;

/** Field visit report with the device's location and the photos' location and time. */
export async function recordFieldVisit(ctx: RequestContext, raw: z.input<typeof visitSchema>) {
  const input = visitSchema.parse(raw);
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    const photoIds: string[] = [];
    for (const p of input.photos) {
      const a = await storeAttachment(tx, ctx, { dealId: deal.id, kind: "visit_photo", file: p, latitude: p.latitude ?? input.latitude ?? null, longitude: p.longitude ?? input.longitude ?? null, takenAt: p.takenAt ?? new Date() });
      photoIds.push(a.id);
    }
    const [v] = await tx.insert(fieldVisits).values({ dealId: deal.id, visitedOn: input.visitedOn, visitorId: ctx.principal.userId, observations: input.observations, checklist: input.checklist, latitude: input.latitude ?? null, longitude: input.longitude ?? null, photoIds, createdBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "field_visit.recorded", entityType: "field_visit", entityId: v!.id, after: { dealRef: deal.code, visitedOn: input.visitedOn, photos: photoIds.length, located: input.latitude != null } });
    return v!;
  });
}

// ---------------------------------------------------------------- agencies

export const AGENCY_KINDS = { valuation: "Valuation", legal_title: "Legal title and search", technical: "Technical or project viability", stock_audit: "Stock audit" } as const;
type AgencyKind = keyof typeof AGENCY_KINDS;
const assignSchema = z.object({
  dealId: z.string().uuid(),
  agencyOrgId: z.string().uuid(),
  kind: z.enum(Object.keys(AGENCY_KINDS) as [AgencyKind, ...AgencyKind[]]),
  collateralId: z.string().uuid().optional(),
  instructions: z.string().trim().min(10).max(2000),
  dueDays: z.coerce.number().int().min(1).max(60).default(7),
});
export async function assignAgency(ctx: RequestContext, raw: z.input<typeof assignSchema>) {
  const input = assignSchema.parse(raw);
  return act(ctx, "agency.assign", {}, async (tx) => {
    const { deal } = await dealRow(tx, input.dealId);
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, input.agencyOrgId));
    if (!org || org.type !== "agency" || org.status !== "active") throw new DomainError("BAD_ORG", "Choose an active agency");
    if (input.collateralId) {
      const [c] = await tx.select({ dealId: collaterals.dealId }).from(collaterals).where(eq(collaterals.id, input.collateralId));
      if (!c || c.dealId !== deal.id) throw new DomainError("BAD_COLLATERAL", "That collateral is not on this deal");
    }
    if (input.kind === "valuation" && !input.collateralId) throw new DomainError("INVALID", "Pick the collateral to value");
    const dueAt = new Date(Date.now() + input.dueDays * 86_400_000);
    const [a] = await tx.insert(agencyAssignments).values({ dealId: deal.id, agencyOrgId: org.id, kind: input.kind, collateralId: input.collateralId ?? null, instructions: input.instructions, dueAt, createdBy: ctx.principal.userId }).returning();
    const [t] = await tx.insert(tasks).values({ orgId: org.id, dealId: deal.id, dealRef: deal.code, workflowState: (await dealRow(tx, deal.id)).state, title: `${AGENCY_KINDS[input.kind]} report for ${deal.code}`, description: input.instructions, assigneeRole: "agency_user", required: false, dueAt, templateKey: `agency_${a!.id}`, href: "/agency", createdBy: ctx.principal.userId }).returning();
    await tx.insert(slaTimers).values({ taskId: t!.id, orgId: org.id, dueAt });
    await writeAudit(tx, actorOf(ctx), { action: "agency.assigned", entityType: "agency_assignment", entityId: a!.id, after: { dealRef: deal.code, agency: org.name, kind: input.kind, dueAt } });
    await notifyOrg(tx, org.id, `New ${AGENCY_KINDS[input.kind].toLowerCase()} work`, `You have new work for ${deal.code}. Open the agency workspace to see the instructions.`);
    return a!;
  });
}

/** The agency's own work list (RLS shows it only its assignments and the deals they belong to). */
export async function agencyInbox(ctx: RequestContext) {
  return read(ctx, "agency.task.work", async (tx) => {
    const rows = await tx
      .select({ a: agencyAssignments, dealCode: deals.code, dealName: deals.name, collateral: collaterals })
      .from(agencyAssignments)
      .innerJoin(deals, eq(deals.id, agencyAssignments.dealId))
      .leftJoin(collaterals, eq(collaterals.id, agencyAssignments.collateralId))
      .orderBy(desc(agencyAssignments.createdAt));
    return rows;
  });
}

const submitSchema = z.object({
  assignmentId: z.string().uuid(),
  report: fileSchema,
  valuationRupees: z.coerce.number().nonnegative().optional(),
  titleClear: z.boolean().optional(),
  remarks: z.string().trim().min(5).max(3000),
});
export async function submitAgencyReport(ctx: RequestContext, raw: z.input<typeof submitSchema>) {
  const input = submitSchema.parse(raw);
  return act(ctx, "agency.task.work", async (tx) => {
    const [a] = await tx.select({ deal: agencyAssignments.dealId, org: agencyAssignments.agencyOrgId }).from(agencyAssignments).where(eq(agencyAssignments.id, input.assignmentId));
    return { assignedOrgIds: a ? [a.org] : [] };
  }, async (tx) => {
    const [a] = await tx.select().from(agencyAssignments).where(eq(agencyAssignments.id, input.assignmentId)).for("update");
    if (!a) throw new DomainError("NOT_FOUND", "Assignment not found");
    if (!["assigned", "returned"].includes(a.status)) throw new DomainError("CLOSED", "This assignment is not open");
    if (a.kind === "valuation" && input.valuationRupees === undefined) throw new DomainError("INVALID", "Enter the value you arrived at");
    if (a.kind === "legal_title" && input.titleClear === undefined) throw new DomainError("INVALID", "Say whether the title is clear");
    const file = await storeAttachment(tx, ctx, { dealId: a.dealId, kind: "agency_report", file: input.report });
    const findings = { valuationPaise: input.valuationRupees !== undefined ? String(BigInt(Math.round(input.valuationRupees * 100))) : null, titleClear: input.titleClear ?? null, remarks: input.remarks };
    await tx.update(agencyAssignments).set({ status: "submitted", reportAttachmentId: file.id, findings, submittedBy: ctx.principal.userId, submittedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(agencyAssignments.id, a.id));
    await tx.update(tasks).set({ status: "done", completedAt: new Date(), completedBy: ctx.principal.userId, completionNote: "Report submitted" }).where(and(eq(tasks.templateKey, `agency_${a.id}`), eq(tasks.status, "open")));
    await writeAudit(tx, actorOf(ctx), { action: "agency.report_submitted", entityType: "agency_assignment", entityId: a.id, after: { attachmentId: file.id, findings } });
    await notifyRole(tx, "credit_analyst", "An agency report arrived", `A ${AGENCY_KINDS[a.kind as AgencyKind].toLowerCase()} report was submitted and is waiting for review.`);
    return { ok: true };
  });
}

/** Staff accept the report (it updates the collateral record) or send it back with a note. */
export async function decideAgencyReport(ctx: RequestContext, input: { assignmentId: string; decision: "accept" | "return"; note?: string }) {
  if (input.decision === "return" && (input.note ?? "").trim().length < 5) throw new DomainError("REASON_REQUIRED", "Say what needs fixing");
  return act(ctx, "agency.assign", {}, async (tx) => {
    const [a] = await tx.select().from(agencyAssignments).where(eq(agencyAssignments.id, input.assignmentId)).for("update");
    if (!a || a.status !== "submitted") throw new DomainError("NOT_SUBMITTED", "There is no submitted report to decide on");
    const f = (a.findings ?? {}) as { valuationPaise?: string | null; titleClear?: boolean | null };
    if (input.decision === "accept" && a.collateralId) {
      if (a.kind === "valuation" && f.valuationPaise) await tx.update(collaterals).set({ marketValuePaise: BigInt(f.valuationPaise), valuedOn: new Date().toISOString().slice(0, 10), valuationSource: "agency", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(collaterals.id, a.collateralId));
      if (a.kind === "legal_title" && f.titleClear !== null && f.titleClear !== undefined) await tx.update(collaterals).set({ titleStatus: f.titleClear ? "clear" : "issues", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(collaterals.id, a.collateralId));
    }
    await tx.update(agencyAssignments).set({ status: input.decision === "accept" ? "accepted" : "returned", decidedBy: ctx.principal.userId, decisionNote: input.note ?? null, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(agencyAssignments.id, a.id));
    await writeAudit(tx, actorOf(ctx), { action: input.decision === "accept" ? "agency.report_accepted" : "agency.report_returned", entityType: "agency_assignment", entityId: a.id, after: { note: input.note ?? null } });
    if (input.decision === "return") await notifyOrg(tx, a.agencyOrgId, "Your report was sent back", `The arranger asked for changes: ${input.note}`);
    return { ok: true };
  });
}

// ---------------------------------------------------------------- facts, fraud, scores, gaps

/** Everything the engines need about a deal, gathered once. */
export async function dealFacts(tx: Tx, dealId: string) {
  const row = await dealRow(tx, dealId);
  const { deal } = row;
  const [{ value: assumptions }] = await Promise.all([cfgValue<{ proposed_rate_pct: number; red_flag_revenue_jump_pct: number }>(tx, "underwriting.assumptions")]);
  const statements = await tx.select().from(financialStatements).where(eq(financialStatements.dealId, dealId));
  const ratios: Ratios | null = computeRatios(
    statements.map((s) => ({ fiscalYear: s.fiscalYear, lines: s.lines as Lines })),
    deal.tenorMonths ? { amountPaise: deal.amountPaise, tenorMonths: deal.tenorMonths, ratePct: assumptions.proposed_rate_pct } : undefined,
  );
  const [profile] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, deal.borrowerOrgId));
  const points = await tx.select().from(dataPoints).where(and(eq(dataPoints.dealId, dealId), isNull(dataPoints.supersededAt)));
  const point = (field: string) => points.filter((p) => p.field === field).sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime())[0];
  const mcaMaster = point("mca.master")?.value as { incorporatedOn?: string } | undefined;
  const incorporated = profile?.incorporatedOn ?? mcaMaster?.incorporatedOn ?? null;
  const vintageYears = incorporated ? Math.floor(((Date.now() - new Date(incorporated).getTime()) / (365.25 * 86_400_000)) * 10) / 10 : null;
  const bureauPulls = await tx.select().from(dataPulls).where(and(eq(dataPulls.orgId, deal.borrowerOrgId), eq(dataPulls.kind, "bureau"), eq(dataPulls.status, "succeeded")));
  const bureauScores = bureauPulls.map((p) => (p.result as { score?: number } | null)?.score).filter((x): x is number => typeof x === "number");
  const bureauScore = bureauScores.length ? Math.min(...bureauScores) : null;
  const pillars = await tx.select().from(pillarAssessments).where(eq(pillarAssessments.dealId, dealId));
  const pillarAverage = pillars.length ? Math.round((pillars.reduce((a, p) => a + p.rating, 0) / pillars.length) * 100) / 100 : null;
  const cols = await tx.select().from(collaterals).where(eq(collaterals.dealId, dealId));
  const flags = await tx.select().from(fraudFlags).where(and(eq(fraudFlags.dealId, dealId), eq(fraudFlags.status, "open")));
  const gstOnTime = point("gst.filings_on_time")?.value as number | undefined;
  const visits = await tx.select({ id: fieldVisits.id }).from(fieldVisits).where(eq(fieldVisits.dealId, dealId));
  const accepted = await tx.select({ kind: agencyAssignments.kind }).from(agencyAssignments).where(and(eq(agencyAssignments.dealId, dealId), eq(agencyAssignments.status, "accepted")));
  return { ...row, assumptions, statements, ratios, profile: profile ?? null, points, point, vintageYears, bureauScore, pillars, pillarAverage, collaterals: cols, openFlags: flags, gstOnTime: gstOnTime ?? null, visits, acceptedKinds: new Set(accepted.map((a) => a.kind)) };
}

/**
 * Red-flag checks (M8). Each finding opens one flag per code until a credit officer, the
 * credit head or risk clears it with a note.
 */
export async function runFraudChecks(ctx: RequestContext, dealId: string) {
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const f = await dealFacts(tx, dealId);
    const found: { code: string; severity: "low" | "medium" | "high"; title: string; detail: Record<string, unknown> }[] = [];
    const [gstBank] = await tx.select().from(crossChecks).where(and(eq(crossChecks.dealId, dealId), eq(crossChecks.checkKey, "gst_vs_bank"))).orderBy(desc(crossChecks.ranAt)).limit(1);
    if (gstBank?.status === "mismatch") found.push({ code: "GST_BANK_MISMATCH", severity: "high", title: "GST sales and bank credits do not agree", detail: gstBank.detail as Record<string, unknown> });
    const tampered = await tx
      .select({ filename: documentVersions.filename, flags: documentVersions.tamperFlags })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(and(eq(documents.dealId, dealId), sql`${documentVersions.tamperFlags} is not null`));
    const serious = tampered.filter((t) => (t.flags as { severity: string }[]).some((x) => x.severity !== "low"));
    if (serious.length) found.push({ code: "DOC_EDITED", severity: "medium", title: "Uploaded documents show signs of editing", detail: { files: serious.map((t) => t.filename) } });
    const bank = f.point("bank.monthly")?.value as { bounces?: number }[] | undefined;
    const bounces = (bank ?? []).reduce((a, m) => a + (m.bounces ?? 0), 0);
    if (bounces > 0) found.push({ code: "BOUNCES", severity: "medium", title: `${bounces} bounce(s) in the bank statements`, detail: { bounces } });
    const cases = (f.point("litigation.cases")?.value ?? []) as { caseType: string; status: string; role: string }[];
    const recovery = Array.isArray(cases) ? cases.filter((c) => c.status === "pending" && c.role === "respondent" && /recovery/i.test(c.caseType)) : [];
    if (recovery.length) found.push({ code: "RECOVERY_SUIT", severity: "medium", title: "A recovery suit against the borrower is pending", detail: { cases: recovery } });
    if (f.ratios?.revenueGrowthPct != null && f.ratios.revenueGrowthPct > f.assumptions.red_flag_revenue_jump_pct) found.push({ code: "REVENUE_JUMP", severity: "medium", title: `Revenue jumped ${f.ratios.revenueGrowthPct}% in the latest year`, detail: { growthPct: f.ratios.revenueGrowthPct } });
    const people = await tx.select({ id: persons.id, panHash: persons.panHash, fullName: persons.fullName }).from(persons).where(and(eq(persons.orgId, f.deal.borrowerOrgId), sql`${persons.panHash} is not null`));
    if (people.length) {
      const shared = await tx.select({ orgId: persons.orgId, panHash: persons.panHash }).from(persons).where(and(inArray(persons.panHash, people.map((p) => p.panHash!)), ne(persons.orgId, f.deal.borrowerOrgId)));
      if (shared.length) found.push({ code: "SHARED_PAN", severity: "high", title: "A promoter's PAN also appears at another borrower", detail: { people: people.filter((p) => shared.some((s) => s.panHash === p.panHash)).map((p) => p.fullName), otherBorrowers: [...new Set(shared.map((s) => s.orgId))].length } });
    }
    const overdue = await tx.select({ id: dataPulls.id }).from(dataPulls).where(and(eq(dataPulls.orgId, f.deal.borrowerOrgId), eq(dataPulls.kind, "bureau"), sql`(${dataPulls.result}->>'overdue')::boolean is true`));
    if (overdue.length) found.push({ code: "BUREAU_OVERDUE", severity: "high", title: "A promoter's bureau report shows an overdue", detail: { pulls: overdue.length } });

    let raised = 0;
    for (const x of found) {
      const r = await tx.insert(fraudFlags).values({ dealId, code: x.code, severity: x.severity, title: x.title, detail: x.detail }).onConflictDoNothing().returning({ id: fraudFlags.id });
      raised += r.length;
    }
    await writeAudit(tx, actorOf(ctx), { action: "fraud.checked", entityType: "deal", entityId: dealId, after: { found: found.map((x) => x.code), newFlags: raised } });
    return { found: found.map((x) => x.code), newFlags: raised };
  });
}

export async function clearFraudFlag(ctx: RequestContext, input: { flagId: string; note: string }) {
  if (input.note.trim().length < 10) throw new DomainError("REASON_REQUIRED", "Explain why the flag can be cleared (at least 10 characters)");
  return act(ctx, "fraud.clear", {}, async (tx) => {
    const [f] = await tx.select().from(fraudFlags).where(eq(fraudFlags.id, input.flagId)).for("update");
    if (!f || f.status !== "open") throw new DomainError("NOT_OPEN", "This flag is not open");
    await tx.update(fraudFlags).set({ status: "cleared", clearedBy: ctx.principal.userId, clearNote: input.note.trim(), clearedAt: new Date() }).where(eq(fraudFlags.id, f.id));
    await writeAudit(tx, actorOf(ctx), { action: "fraud.flag_cleared", entityType: "fraud_flag", entityId: f.id, after: { code: f.code, note: input.note.trim() } });
    return { ok: true };
  });
}

export function bestCover(f: Awaited<ReturnType<typeof dealFacts>>, profile?: Pick<LenderProfile, "security">) {
  const sec = profile ?? { security: Object.keys(SECURITY_TYPES).filter((t) => !t.endsWith("guarantee")).map((t) => ({ type: t as keyof typeof SECURITY_TYPES, haircutPct: 0 })) };
  return securityCover(f.collaterals, sec, f.deal.amountPaise);
}

export function metricInputs(f: Awaited<ReturnType<typeof dealFacts>>): Partial<Record<Metric, number | null>> {
  return {
    dscrWithProposed: f.ratios?.dscrWithProposed ?? null,
    dscr: f.ratios?.dscr ?? null,
    debtToEbitda: f.ratios?.debtToEbitda ?? null,
    interestCover: f.ratios?.interestCover ?? null,
    currentRatio: f.ratios?.currentRatio ?? null,
    tolTnw: f.ratios?.tolTnw ?? null,
    ebitdaMarginPct: f.ratios?.ebitdaMarginPct ?? null,
    revenueGrowthPct: f.ratios?.revenueGrowthPct ?? null,
    securityCover: f.collaterals.length ? bestCover(f).cover : null,
    vintageYears: f.vintageYears,
    bureauScore: f.bureauScore,
    pillarAverage: f.pillarAverage,
    gstFilingsOnTime: f.gstOnTime,
    openRedFlags: f.openFlags.length,
  };
}

/** Runs the champion scorecard (and the challenger, if switched on) and records the config versions used. */
export async function runScorecards(ctx: RequestContext, dealId: string) {
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const f = await dealFacts(tx, dealId);
    const inputs = metricInputs(f);
    const champ = await cfgValue<Scorecard>(tx, "underwriting.scorecard");
    const chall = await cfgValue<{ enabled: boolean; scorecard: Scorecard }>(tx, "underwriting.scorecard_challenger");
    const out = [];
    const runs: { role: "champion" | "challenger"; card: Scorecard; v: typeof champ.version }[] = [{ role: "champion", card: champ.value ?? CHAMPION_SCORECARD, v: champ.version }];
    if (chall.value.enabled) runs.push({ role: "challenger", card: chall.value.scorecard ?? CHALLENGER_SCORECARD, v: chall.version });
    for (const r of runs) {
      const s = scoreWith(r.card, inputs);
      const [row] = await tx.insert(scores).values({ dealId, role: r.role, scorecardKey: r.card.key, configVersionId: r.v?.id ?? null, configVersionNo: r.v?.version ?? null, inputs, breakdown: s.breakdown, total: s.total, grade: s.grade, computedBy: ctx.principal.userId }).returning();
      out.push(row!);
    }
    await writeAudit(tx, actorOf(ctx), { action: "score.computed", entityType: "deal", entityId: dealId, after: Object.fromEntries(out.map((o) => [o.role, { total: o.total, grade: o.grade, version: o.configVersionNo }])) });
    return out;
  });
}

type Gap = { key: string; text: string };

/** Compares one lender's profile with the deal. Hard fails exclude the lender; soft gaps become tasks. */
export function assessLender(f: Awaited<ReturnType<typeof dealFacts>>, profile: LenderProfile) {
  const h = profile.hardLimits;
  const hard: Gap[] = [];
  const soft: Gap[] = [];
  const amount = BigInt(f.deal.amountPaise);
  if (!h.loanTypes.includes(f.deal.loanType)) hard.push({ key: "loan_type", text: `Does not offer ${f.deal.loanType.toLowerCase()}` });
  if (BigInt(h.ticketMinPaise) > amount || BigInt(h.ticketMaxPaise) < amount) hard.push({ key: "ticket", text: "Loan amount is outside the lender's ticket size" });
  if (!f.deal.sector) soft.push({ key: "sector", text: "Record the borrower's sector on the deal" });
  else if (h.excludedSectors.includes(f.deal.sector)) hard.push({ key: "sector_excluded", text: `The lender excludes ${f.deal.sector}` });
  else if (!h.sectors.includes(f.deal.sector)) hard.push({ key: "sector", text: `The lender does not lend to ${f.deal.sector}` });
  if (h.states.length) soft.push({ key: "state", text: `Confirm the borrower's plant is in one of: ${h.states.join(", ")}` });
  if (!f.deal.tenorMonths) soft.push({ key: "tenor", text: "Set the proposed tenor on the deal" });
  else if (f.deal.tenorMonths < h.tenorMinMonths || f.deal.tenorMonths > h.tenorMaxMonths) hard.push({ key: "tenor", text: `Tenor of ${f.deal.tenorMonths} months is outside ${h.tenorMinMonths} to ${h.tenorMaxMonths}` });
  const check = (key: string, value: number | null, ok: (v: number) => boolean, failText: (v: number) => string, missing: string) => {
    if (value === null || value === undefined) soft.push({ key, text: missing });
    else if (!ok(value)) hard.push({ key, text: failText(value) });
  };
  const revenue = f.ratios ? BigInt(Math.round(f.ratios.revenue * 100)) : null;
  if (revenue === null) soft.push({ key: "turnover", text: "Spread the latest year's financials (turnover is needed)" });
  else if (revenue < BigInt(h.minTurnoverPaise)) hard.push({ key: "turnover", text: "Turnover is below the lender's minimum" });
  check("vintage", f.vintageYears, (v) => v >= h.minVintageYears, (v) => `${v} years in business, below ${h.minVintageYears}`, "Get the incorporation date (MCA pull or company record)");
  // Tested on unrounded values (shown rounded), so a value just under a lender's minimum does not round up to pass.
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const exactDscr = f.ratios ? (f.ratios.exact?.dscrWithProposed ?? f.ratios.dscrWithProposed) : null;
  const exactLeverage = f.ratios ? (f.ratios.exact?.debtToEbitda ?? f.ratios.debtToEbitda) : null;
  check("dscr", exactDscr, (v) => v >= h.minDscr, (v) => `DSCR ${r2(v)} is below ${h.minDscr}`, "Spread financials and set the tenor so DSCR can be worked out");
  check("leverage", exactLeverage, (v) => v <= h.maxDebtToEbitda, (v) => `Debt to EBITDA ${r2(v)} is above ${h.maxDebtToEbitda}`, "Spread financials so debt to EBITDA can be worked out");
  const cover = f.collaterals.length ? securityCover(f.collaterals, profile, f.deal.amountPaise).exactCover : null;
  check("security_cover", cover, (v) => v >= h.minSecurityCover, (v) => `Security cover ${r2(v)} is below ${h.minSecurityCover}`, "Add the collateral to the register");
  check("bureau", f.bureauScore, (v) => v >= h.minBureauScore, (v) => `Lowest promoter bureau score ${v} is below ${h.minBureauScore}`, "Run the promoters' bureau checks");
  // Diligence standards: missing items are soft gaps that become tasks.
  if (f.statements.length < profile.diligence.auditedYears) soft.push({ key: "audited_years", text: `Spread ${profile.diligence.auditedYears} years of audited financials (have ${f.statements.length})` });
  const have: Record<string, boolean> = {
    valuation_report: f.acceptedKinds.has("valuation"),
    legal_title_report: f.acceptedKinds.has("legal_title"),
    technical_report: f.acceptedKinds.has("technical"),
    stock_audit: f.acceptedKinds.has("stock_audit"),
    field_visit: f.visits.length > 0,
    cma_data: f.statements.length >= 2,
    insurance: f.collaterals.filter((c) => ["land_building", "plant_machinery", "stock_debtors"].includes(c.securityType)).every((c) => Boolean(c.insurer && c.insuranceExpiry && c.insuranceExpiry > new Date().toISOString().slice(0, 10))),
  };
  for (const item of profile.diligence.required) if (!have[item]) soft.push({ key: `diligence_${item}`, text: `Get the ${DILIGENCE_ITEMS[item as keyof typeof DILIGENCE_ITEMS].toLowerCase()}` });
  return { result: hard.length ? ("hard_fail" as const) : soft.length ? ("soft_gaps" as const) : ("eligible" as const), hard, soft, cover };
}

/** Gap analysis against every active lender's current profile; soft gaps become analyst tasks. */
export async function runGapAnalysis(ctx: RequestContext, dealId: string) {
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const f = await dealFacts(tx, dealId);
    const profiles = await tx
      .select({ lender: lenders, version: lenderProfileVersions, orgName: organizations.name })
      .from(lenderProfileVersions)
      .innerJoin(lenders, eq(lenders.id, lenderProfileVersions.lenderId))
      .innerJoin(organizations, eq(organizations.id, lenders.orgId))
      .where(and(eq(lenderProfileVersions.status, "active"), eq(lenders.status, "active")));
    const platformOrg = await platformOrgId(tx);
    const results = [];
    let tasksMade = 0;
    for (const p of profiles) {
      const a = assessLender(f, p.version.profile as LenderProfile);
      const [row] = await tx.insert(lenderGaps).values({ dealId, lenderId: p.lender.id, profileVersionId: p.version.id, result: a.result, hardFails: a.hard, softGaps: a.soft, securityCover: a.cover, ranBy: ctx.principal.userId }).returning();
      if (a.result === "soft_gaps") {
        for (const g of a.soft) {
          const key = `gap_${g.key}`;
          const [open] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, key), eq(tasks.status, "open")));
          if (open) continue; // one task per gap, whichever lenders need it
          const dueAt = new Date(Date.now() + 72 * 3_600_000);
          const [t] = await tx.insert(tasks).values({ orgId: platformOrg, dealId, dealRef: f.deal.code, workflowState: f.state, title: `${g.text} (needed by ${p.orgName})`, assigneeRole: "credit_analyst", required: false, dueAt, templateKey: key, href: `/staff/deals/${dealId}/underwriting`, createdBy: ctx.principal.userId }).returning();
          await tx.insert(slaTimers).values({ taskId: t!.id, orgId: platformOrg, dueAt });
          tasksMade++;
        }
      }
      results.push({ ...row!, lenderName: p.orgName, profileVersionNo: p.version.versionNo });
    }
    await writeAudit(tx, actorOf(ctx), { action: "gap_analysis.run", entityType: "deal", entityId: dealId, after: { lenders: results.map((r) => ({ lender: r.lenderName, result: r.result })), tasksMade } });
    return { results, tasksMade };
  });
}

/** The underwriting workspace for one deal. */
export async function underwritingView(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    await logStaffAccess(tx, ctx, { dealId }, "deal.underwriting");
    const f = await dealFacts(tx, dealId);
    const { value: pillars } = await cfgValue<Pillars>(tx, "underwriting.pillars");
    const latestScores = await tx.execute(sql`select distinct on (role) * from scores where deal_id = ${dealId} order by role, computed_at desc`);
    const gaps = await tx.execute(sql`select distinct on (g.lender_id) g.*, o.name as lender_name, v.version_no from lender_gaps g join lenders l on l.id = g.lender_id join organizations o on o.id = l.org_id join lender_profile_versions v on v.id = g.profile_version_id where g.deal_id = ${dealId} order by g.lender_id, g.ran_at desc`);
    const allFlags = await tx.select().from(fraudFlags).where(eq(fraudFlags.dealId, dealId)).orderBy(desc(fraudFlags.raisedAt));
    const assignments = await tx.select({ a: agencyAssignments, agency: organizations.name }).from(agencyAssignments).innerJoin(organizations, eq(organizations.id, agencyAssignments.agencyOrgId)).where(eq(agencyAssignments.dealId, dealId)).orderBy(desc(agencyAssignments.createdAt));
    const visits = await tx.select().from(fieldVisits).where(eq(fieldVisits.dealId, dealId)).orderBy(desc(fieldVisits.createdAt));
    const files = await tx.select().from(attachments).where(eq(attachments.dealId, dealId));
    const agencies = await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(and(eq(organizations.type, "agency"), eq(organizations.status, "active")));
    const mappings = await tx.select().from(spreadMappings).where(eq(spreadMappings.orgId, f.deal.borrowerOrgId));
    const group = await groupExposureTx(tx, f.deal.borrowerOrgId);
    return {
      group,
      deal: f.deal, state: f.state, statements: f.statements.sort((a, b) => b.fiscalYear.localeCompare(a.fiscalYear)), ratios: f.ratios, vintageYears: f.vintageYears, bureauScore: f.bureauScore,
      pillars: pillars ?? DEFAULT_PILLARS, assessments: f.pillars, pillarAverage: f.pillarAverage, collaterals: f.collaterals, cover: f.collaterals.length ? bestCover(f) : null,
      scores: latestScores.rows as unknown as (typeof scores.$inferSelect & { role: string; scorecard_key: string; config_version_no: number | null; computed_at: Date })[],
      gaps: gaps.rows as unknown as { id: string; lender_name: string; version_no: number; result: string; hard_fails: Gap[]; soft_gaps: Gap[]; security_cover: number | null; ran_at: Date }[],
      flags: allFlags, assignments, visits, files, agencies, mappings, inputs: metricInputs(f), assumptions: f.assumptions,
    };
  });
}

/** Returns an attachment's bytes to staff, or to the agency that uploaded it; the read is logged. */
export async function readAttachment(ctx: RequestContext, attachmentId: string) {
  return act(ctx, ctx.principal.activeOrgType === "agency" ? "agency.task.work" : "deal.view", {}, async (tx) => {
    const [a] = await tx.select().from(attachments).where(eq(attachments.id, attachmentId));
    if (!a) throw new DomainError("NOT_FOUND", "File not found");
    const bytes = await getStorage().get(a.storageKey);
    await writeAudit(tx, actorOf(ctx), { action: "attachment.read", entityType: "attachment", entityId: a.id, after: { filename: a.filename } });
    return { bytes, filename: a.filename, contentType: a.contentType };
  });
}

// ---- Promoter groups (role review CR-1) ----

const groupSchema = z.object({ orgId: z.string().uuid(), groupName: z.string().trim().max(160) });

/** Links a borrower to a promoter group by name (created on first use); an empty name unlinks it. */
export async function setBorrowerGroup(ctx: RequestContext, raw: z.input<typeof groupSchema>) {
  const input = groupSchema.parse(raw);
  return act(ctx, "underwriting.edit", {}, async (tx) => {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, input.orgId)).for("update");
    if (!org || org.type !== "borrower") throw new DomainError("NOT_FOUND", "Borrower not found");
    let groupId: string | null = null;
    if (input.groupName) {
      const [existing] = await tx.select().from(borrowerGroups).where(sql`lower(${borrowerGroups.name}) = lower(${input.groupName})`);
      groupId = existing?.id ?? (await tx.insert(borrowerGroups).values({ name: input.groupName, createdBy: ctx.principal.userId }).returning())[0]!.id;
    }
    await tx.update(organizations).set({ groupId, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(organizations.id, org.id));
    await writeAudit(tx, actorOf(ctx), { action: "borrower.group_set", entityType: "organization", entityId: org.id, before: { groupId: org.groupId }, after: { groupId, groupName: input.groupName || null } });
    return { groupId };
  });
}

const LIVE_STATES = ["lead", "qualified", "mandated", "onboarding", "analysis", "diligence", "memo_draft", "in_approval", "approved", "outreach", "lender_review", "term_sheet_signed", "closing", "disbursed", "monitoring", "renewal_due"];

/** Total of live deals across every borrower in the same promoter group (or the borrower alone). */
export async function groupExposureTx(tx: Tx, borrowerOrgId: string) {
  const [org] = await tx.select({ groupId: organizations.groupId }).from(organizations).where(eq(organizations.id, borrowerOrgId));
  const groupId = org?.groupId ?? null;
  const members = groupId ? (await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.groupId, groupId))) : [{ id: borrowerOrgId, name: "" }];
  const ids = members.map((m) => m.id);
  const rows = (
    await tx
      .select({ borrower_org_id: deals.borrowerOrgId, deals: sql<number>`count(*)::int`, amount: sql<string>`coalesce(sum(${deals.amountPaise}), 0)::text` })
      .from(deals)
      .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
      .where(and(inArray(deals.borrowerOrgId, ids), inArray(workflowInstances.state, LIVE_STATES)))
      .groupBy(deals.borrowerOrgId)
  ).map((r) => ({ ...r, borrower_org_id: r.borrower_org_id as string }));
  const [group] = groupId ? await tx.select().from(borrowerGroups).where(eq(borrowerGroups.id, groupId)) : [];
  return {
    group: group ? { id: group.id, name: group.name } : null,
    members: members.map((m) => ({ ...m, deals: rows.find((r) => r.borrower_org_id === m.id)?.deals ?? 0, amountPaise: BigInt(rows.find((r) => r.borrower_org_id === m.id)?.amount ?? "0") })),
    totalPaise: rows.reduce((t, r) => t + BigInt(r.amount), 0n),
  };
}

export async function groupExposure(ctx: RequestContext, borrowerOrgId: string) {
  return read(ctx, "deal.view", (tx) => groupExposureTx(tx, borrowerOrgId));
}
