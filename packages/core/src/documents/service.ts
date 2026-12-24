import { createHash, randomUUID } from "node:crypto";
import { aliasedTable, and, asc, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { checkPdf, MockScanAdapter, type ScanAdapter } from "@msme/adapters";
import { writeAudit, writeDataAccess } from "@msme/audit";
import { authUser, deals, documentReminders, documents, documentVersions, slaTimers, SYSTEM_CONTEXT, tasks, withTenant, workflowInstances, type Tx } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { raiseException } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";
import { defineJob } from "../jobs/runner";
import { getStorage } from "./storage";

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const ALLOWED_TYPES: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "text/csv": [".csv"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
};

let scanner: ScanAdapter = new MockScanAdapter();
export const getScanner = () => scanner;
export function setScanner(s: ScanAdapter) {
  scanner = s;
}

export interface ChecklistItem {
  key: string;
  title: string;
  category: string;
  required: boolean;
}

export async function checklistForLoanType(tx: Tx, loanType: string): Promise<ChecklistItem[]> {
  const v = await getEffectiveConfigTx(tx, "documents.checklists");
  const all = (v?.value ?? CONFIG_ITEMS.find((c) => c.key === "documents.checklists")!.initial) as Record<string, ChecklistItem[]>;
  return all[loanType] ?? all["Term loan"] ?? [];
}

/** Classification by filename, used when a file is not uploaded against a checklist item. */
const RULES: [RegExp, string][] = [
  [/gst|gstr/i, "GST returns"],
  [/bank|statement/i, "Bank statements"],
  [/itr|income.?tax/i, "Tax returns"],
  [/audit|balance.?sheet|p&l|profit|financial/i, "Financial statements"],
  [/moa|aoa|incorporat|deed/i, "Constitution documents"],
  [/resolution/i, "Authorisations"],
  [/quot|proforma|invoice/i, "Asset documents"],
  [/sanction/i, "Existing loans"],
];
export function classifyByFilename(name: string) {
  return RULES.find(([r]) => r.test(name))?.[1] ?? "Other";
}

/** Each checklist item and its document's state; complete when every required item is accepted and clean. */
export async function checklistStatusTx(tx: Tx, dealId: string) {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId));
  if (!deal) throw new DomainError("NOT_FOUND", "Deal not found");
  const items = await checklistForLoanType(tx, deal.loanType);
  const docs = await tx.select().from(documents).where(eq(documents.dealId, dealId));
  const versions = docs.length ? await tx.select().from(documentVersions).where(inArray(documentVersions.documentId, docs.map((d) => d.id))).orderBy(desc(documentVersions.docVersion)) : [];
  const rows = items.map((item) => {
    const doc = docs.find((d) => d.requirementKey === item.key) ?? null;
    const current = doc ? versions.find((v) => v.documentId === doc.id && v.docVersion === doc.currentVersion) ?? null : null;
    const done = Boolean(doc && current && current.scanStatus === "clean" && doc.reviewStatus === "accepted");
    return { item, doc, current, versions: doc ? versions.filter((v) => v.documentId === doc.id) : [], done };
  });
  const extra = docs.filter((d) => !d.requirementKey).map((doc) => ({ doc, current: versions.find((v) => v.documentId === doc.id && v.docVersion === doc.currentVersion) ?? null, versions: versions.filter((v) => v.documentId === doc.id) }));
  const missing = rows.filter((r) => r.item.required && !r.done);
  return { deal, rows, extra, complete: missing.length === 0, missing };
}

async function dealForBorrower(tx: Tx, ctx: RequestContext, dealId: string) {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId));
  if (!deal) throw new DomainError("NOT_FOUND", "Deal not found");
  if (ctx.principal.activeOrgType !== "platform" && deal.borrowerOrgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Deal not found");
  return deal;
}

const uploadSchema = z.object({
  dealId: z.string().uuid(),
  requirementKey: z.string().optional(),
  title: z.string().trim().max(200).optional(),
  filename: z.string().trim().min(1).max(200),
  contentType: z.string(),
  bytes: z.instanceof(Uint8Array),
});

/**
 * Upload (document service): type and size checks, SHA-256, storage, a new version with its scan
 * pending. Nobody can open the file until the scan marks it clean.
 */
export async function uploadDocument(ctx: RequestContext, raw: z.input<typeof uploadSchema>, opts: { scanNow?: boolean } = {}) {
  const input = uploadSchema.parse(raw);
  if (input.bytes.byteLength === 0) throw new DomainError("EMPTY", "The file is empty");
  if (input.bytes.byteLength > MAX_UPLOAD_BYTES) throw new DomainError("TOO_LARGE", "Files can be up to 4 MB in this proof of concept");
  const ext = input.filename.toLowerCase().slice(input.filename.lastIndexOf("."));
  const allowed = ALLOWED_TYPES[input.contentType];
  if (!allowed || !allowed.includes(ext)) throw new DomainError("BAD_TYPE", "Upload a PDF, PNG, JPG, CSV or XLSX file");
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const version = await act(ctx, "document.upload", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const deal = await dealForBorrower(tx, ctx, input.dealId);
    let item: ChecklistItem | undefined;
    if (input.requirementKey) {
      item = (await checklistForLoanType(tx, deal.loanType)).find((i) => i.key === input.requirementKey);
      if (!item) throw new DomainError("BAD_ITEM", "That item is not on this deal's checklist");
    }
    let [doc] = item
      ? await tx.select().from(documents).where(and(eq(documents.dealId, deal.id), eq(documents.requirementKey, item.key))).for("update")
      : [];
    if (!doc) {
      [doc] = await tx
        .insert(documents)
        .values({
          orgId: deal.borrowerOrgId,
          dealId: deal.id,
          requirementKey: item?.key ?? null,
          category: item?.category ?? classifyByFilename(input.filename),
          classifiedBy: item ? "checklist" : "filename_rule",
          title: item?.title ?? (input.title || input.filename),
          createdBy: ctx.principal.userId,
        })
        .returning();
    }
    const next = doc!.currentVersion + 1;
    const key = `documents/${deal.borrowerOrgId}/${doc!.id}/v${next}-${randomUUID()}`;
    await getStorage().put(key, input.bytes, { contentType: input.contentType, writeOnce: true });
    const [v] = await tx
      .insert(documentVersions)
      .values({ documentId: doc!.id, orgId: deal.borrowerOrgId, docVersion: next, storageKey: key, filename: input.filename, contentType: input.contentType, sizeBytes: input.bytes.byteLength, sha256, uploadedBy: ctx.principal.userId })
      .returning();
    // A new version needs a fresh review.
    await tx.update(documents).set({ currentVersion: next, reviewStatus: "pending", reviewNote: null, reviewedBy: null, reviewedAt: null, updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(documents.id, doc!.id));
    await writeAudit(tx, actorOf(ctx), { action: "document.uploaded", entityType: "document", entityId: doc!.id, after: { version: next, filename: input.filename, sizeBytes: input.bytes.byteLength, sha256, requirementKey: item?.key ?? null, dealCode: deal.code } });
    return v!;
  });
  if (opts.scanNow !== false) await scanVersion(version.id);
  return version;
}

/** Virus scan and, for PDFs, tamper checks. Runs as the system after upload, or from the scan job. */
export async function scanVersion(versionId: string) {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [v] = await tx.select().from(documentVersions).where(eq(documentVersions.id, versionId)).for("update");
    if (!v || v.scanStatus !== "pending") return v ?? null;
    let bytes: Uint8Array;
    try {
      bytes = await getStorage().get(v.storageKey);
    } catch {
      await tx.update(documentVersions).set({ scanStatus: "failed", scannedAt: new Date() }).where(eq(documentVersions.id, v.id));
      return { ...v, scanStatus: "failed" };
    }
    const r = await scanner.scan(bytes);
    const tamper = v.contentType === "application/pdf" ? checkPdf(bytes).flags : [];
    const scanStatus = r.clean ? "clean" : "infected";
    await tx.update(documentVersions).set({ scanStatus, scanSignature: r.signature ?? null, scannedAt: new Date(), tamperFlags: tamper.length ? tamper : null }).where(eq(documentVersions.id, v.id));
    const [doc] = await tx.select().from(documents).where(eq(documents.id, v.documentId));
    await writeAudit(tx, { userId: null, orgId: null }, { action: r.clean ? "document.scanned_clean" : "document.scan_infected", entityType: "document_version", entityId: v.id, after: { signature: r.signature ?? null, tamperFlags: tamper.map((f) => f.code) } });
    if (!r.clean) {
      await raiseException(tx, { userId: null, orgId: null }, { code: "DOC_INFECTED", severity: "high", title: `Uploaded file failed the virus scan: ${v.filename}`, entityType: "document_version", entityId: v.id, controlCode: "DOC-01", detail: { signature: r.signature, documentId: v.documentId }, dedupeKey: `scan:${v.id}` });
    }
    const serious = tamper.filter((f) => f.severity !== "low");
    if (serious.length) {
      await raiseException(tx, { userId: null, orgId: null }, { code: "DOC_TAMPER_FLAG", severity: serious.some((f) => f.severity === "high") ? "high" : "medium", title: `Possible editing in ${v.filename}${doc?.title ? ` (${doc.title})` : ""}`, entityType: "document_version", entityId: v.id, controlCode: "DOC-01", ownerRole: "credit_analyst", detail: { flags: serious }, dedupeKey: `tamper:${v.id}` });
    }
    return { ...v, scanStatus, tamperFlags: tamper };
  });
}

/** Returns the bytes of a clean version to someone allowed to see it, and logs the read. */
export async function readDocumentVersion(ctx: RequestContext, versionId: string) {
  const perm = ctx.principal.activeOrgType === "platform" ? "borrower.view" : "document.upload";
  const v = await act(ctx, perm, {}, async (tx) => {
    const [row] = await tx.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    if (!row) throw new DomainError("NOT_FOUND", "File not found");
    if (row.scanStatus !== "clean") throw new DomainError("NOT_SCANNED", row.scanStatus === "pending" ? "This file is still being scanned and cannot be opened yet" : "This file failed its scan and cannot be opened");
    await writeDataAccess(tx, actorOf(ctx), { targetOrgId: row.orgId, entityType: "document_version", entityId: row.id, purpose: "document.read" });
    return row;
  });
  const bytes = await getStorage().get(v.storageKey);
  if (createHash("sha256").update(bytes).digest("hex") !== v.sha256) throw new DomainError("INTEGRITY", "The stored file does not match its fingerprint");
  return { bytes, filename: v.filename, contentType: v.contentType };
}

const reviewSchema = z.object({ documentId: z.string().uuid(), decision: z.enum(["accepted", "rejected"]), note: z.string().trim().max(1000).optional() });

/** Staff accept or reject the current version. Only clean files can be accepted. */
export async function reviewDocument(ctx: RequestContext, raw: z.input<typeof reviewSchema>) {
  const input = reviewSchema.parse(raw);
  if (input.decision === "rejected" && (input.note ?? "").length < 5) throw new DomainError("REASON_REQUIRED", "Tell the borrower why, in at least 5 characters");
  return act(ctx, "document.review", {}, async (tx) => {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, input.documentId)).for("update");
    if (!doc) throw new DomainError("NOT_FOUND", "Document not found");
    const [v] = await tx.select().from(documentVersions).where(and(eq(documentVersions.documentId, doc.id), eq(documentVersions.docVersion, doc.currentVersion)));
    if (!v) throw new DomainError("NO_FILE", "Nothing uploaded yet");
    if (input.decision === "accepted" && v.scanStatus !== "clean") throw new DomainError("NOT_SCANNED", "Only a file that passed its scan can be accepted");
    if (v.uploadedBy === ctx.principal.userId) throw new DomainError("SOD", "You uploaded this file, so someone else must review it");
    await tx.update(documents).set({ reviewStatus: input.decision, reviewNote: input.note || null, reviewedBy: ctx.principal.userId, reviewedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(documents.id, doc.id));
    await writeAudit(tx, actorOf(ctx), { action: `document.${input.decision}`, entityType: "document", entityId: doc.id, after: { version: doc.currentVersion, note: input.note ?? null } });
    if (input.decision === "rejected") {
      await notifyOrg(tx, doc.orgId, `Please upload ${doc.title} again`, `Our team could not accept "${doc.title}": ${input.note}. Please upload a new version in the borrower portal under Documents.`, "borrower_admin");
    }
    if (doc.dealId) await completeDocsTaskIfDone(tx, doc.dealId, ctx.principal.userId);
    return { ok: true };
  });
}

/** Completes the onboarding documents task once every required checklist item is accepted. */
export async function completeDocsTaskIfDone(tx: Tx, dealId: string, actorId: string) {
  const status = await checklistStatusTx(tx, dealId);
  if (!status.complete) return false;
  const done = await tx
    .update(tasks)
    .set({ status: "done", completedAt: new Date(), completedBy: actorId, completionNote: "Every required document is accepted" })
    .where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "upload_financials"), eq(tasks.status, "open")))
    .returning({ id: tasks.id });
  if (done.length) await tx.update(slaTimers).set({ status: "met", updatedAt: new Date() }).where(and(inArray(slaTimers.taskId, done.map((d) => d.id)), eq(slaTimers.status, "running")));
  return true;
}

/** Checklist and files for one deal: staff (borrower.view) or the deal's own borrower. */
export async function dealDocuments(ctx: RequestContext, dealId: string) {
  const perm = ctx.principal.activeOrgType === "platform" ? "borrower.view" : "document.upload";
  return read(ctx, perm, async (tx) => {
    await dealForBorrower(tx, ctx, dealId);
    const status = await checklistStatusTx(tx, dealId);
    // Borrowers do not see tamper flags or scan signatures; those are for reviewers.
    if (ctx.principal.activeOrgType !== "platform") {
      for (const r of status.rows) for (const v of r.versions) Object.assign(v, { tamperFlags: null, scanSignature: null });
    }
    return status;
  });
}

/** The borrower's deals, for its documents page. */
export async function borrowerDeals(ctx: RequestContext) {
  return read(ctx, "document.upload", (tx) =>
    tx
      .select({ id: deals.id, code: deals.code, name: deals.name, loanType: deals.loanType, state: workflowInstances.state })
      .from(deals)
      .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
      .where(eq(deals.borrowerOrgId, ctx.principal.activeOrgId))
      .orderBy(desc(deals.createdAt)),
  );
}

export const reviewer = aliasedTable(authUser, "reviewer");

defineJob("documents.scan_pending", "Scan uploaded files still waiting for their virus scan", async (tx) => {
  const pending = await tx.select({ id: documentVersions.id }).from(documentVersions).where(eq(documentVersions.scanStatus, "pending")).orderBy(asc(documentVersions.uploadedAt)).limit(50);
  for (const p of pending) await scanVersion(p.id);
  return { scanned: pending.length };
});

/** Reminds borrowers at onboarding about missing documents, at most every three days per deal. */
defineJob("documents.reminders", "Remind borrowers about documents still missing at onboarding", async (tx) => {
  const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
  const onboarding = await tx
    .select({ id: deals.id, code: deals.code, borrowerOrgId: deals.borrowerOrgId, last: documentReminders.lastSentAt })
    .from(deals)
    .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
    .leftJoin(documentReminders, eq(documentReminders.dealId, deals.id))
    .where(and(eq(workflowInstances.state, "onboarding"), or(isNull(documentReminders.lastSentAt), lt(documentReminders.lastSentAt, threeDaysAgo))));
  let sent = 0;
  for (const d of onboarding) {
    const s = await checklistStatusTx(tx, d.id);
    if (s.complete) continue;
    const list = s.missing.map((m) => `- ${m.item.title}${m.doc?.reviewStatus === "rejected" ? " (please upload again)" : ""}`).join("\n");
    await notifyOrg(tx, d.borrowerOrgId, `Documents still needed for ${d.code}`, `These documents are still needed before we can start the analysis:\n${list}\nYou can upload them in the borrower portal under Documents.`);
    await tx
      .insert(documentReminders)
      .values({ dealId: d.id, lastSentAt: new Date(), missing: s.missing.length })
      .onConflictDoUpdate({ target: documentReminders.dealId, set: { lastSentAt: new Date(), missing: s.missing.length } });
    sent++;
  }
  return { reminded: sent };
});

