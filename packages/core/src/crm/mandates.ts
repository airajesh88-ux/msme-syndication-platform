import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { rolesInActiveOrg } from "@msme/authz";
import { writeAudit } from "@msme/audit";
import { deals, mandateLetters, organizations, slaTimers, tasks, workflowInstances } from "@msme/db";
import { CONFIG_ITEMS } from "../config/schemas";
import { getEffectiveConfigTx } from "../config/service";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { mandateLetterText, sha256 } from "./documents";
import { mandateTerms } from "./partners";
import { notifyOrg } from "./notify";
import { getESign } from "../esign/service";

type FeeSchedule = { arrangement_fee_bps: number; gst_rate_bps: number; minimum_fee_paise: string };

/**
 * Generates a mandate letter from the deal and the approved fee schedule and sends it to the
 * borrower, who gets a task to sign it. A new version replaces any unsigned one.
 */
export async function sendMandateLetter(ctx: RequestContext, dealId: string) {
  return act(ctx, "deal.create", {}, async (tx) => {
    const [row] = await tx
      .select({ deal: deals, wf: workflowInstances, borrowerName: organizations.name })
      .from(deals)
      .innerJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
      .innerJoin(organizations, eq(organizations.id, deals.borrowerOrgId))
      .where(eq(deals.id, dealId))
      .for("update", { of: deals });
    if (!row) throw new DomainError("NOT_FOUND", "Deal not found");
    if (row.wf.state !== "qualified") throw new DomainError("WRONG_STAGE", "Mandate letters are sent while the deal is at the Qualified stage");
    const previous = await tx.select().from(mandateLetters).where(eq(mandateLetters.dealId, dealId)).orderBy(desc(mandateLetters.docVersion));
    if (previous.some((m) => m.status === "signed")) throw new DomainError("ALREADY_SIGNED", "The borrower has already signed a mandate letter for this deal");
    const fees = ((await getEffectiveConfigTx(tx, "fees.schedule"))?.value ?? CONFIG_ITEMS.find((c) => c.key === "fees.schedule")!.initial) as FeeSchedule;
    const terms = await mandateTerms(tx);
    const minimum = BigInt(fees.minimum_fee_paise);
    const computed = (row.deal.amountPaise * BigInt(fees.arrangement_fee_bps)) / 10_000n;
    const feePaise = computed > minimum ? computed : minimum;
    const version = (previous[0]?.docVersion ?? 0) + 1;
    const body = mandateLetterText({
      dealCode: row.deal.code,
      dealName: row.deal.name,
      borrowerName: row.borrowerName,
      amountPaise: row.deal.amountPaise,
      loanType: row.deal.loanType,
      feeBps: fees.arrangement_fee_bps,
      feePaise,
      minimumFeePaise: minimum,
      gstBps: fees.gst_rate_bps,
      exclusivityDays: terms.exclusivity_days,
      validityDays: terms.validity_days,
      issuedAt: new Date(),
      version,
    });
    // Replace any unsigned earlier version and its signing task.
    for (const p of previous.filter((m) => m.status === "sent")) {
      await tx.update(mandateLetters).set({ status: "cancelled", updatedAt: new Date(), updatedBy: ctx.principal.userId }).where(eq(mandateLetters.id, p.id));
    }
    const oldTasks = await tx
      .update(tasks)
      .set({ status: "cancelled", completionNote: "Replaced by a new mandate letter", updatedAt: new Date() })
      .where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "sign_mandate"), eq(tasks.status, "open")))
      .returning({ id: tasks.id });
    for (const t of oldTasks) await tx.update(slaTimers).set({ status: "cancelled", updatedAt: new Date() }).where(eq(slaTimers.taskId, t.id));

    const [letter] = await tx
      .insert(mandateLetters)
      .values({ dealId, borrowerOrgId: row.deal.borrowerOrgId, docVersion: version, feeBps: fees.arrangement_fee_bps, feePaise, body, sha256: sha256(body), createdBy: ctx.principal.userId })
      .returning();
    const dueAt = new Date(Date.now() + 120 * 3_600_000);
    const [signTask] = await tx
      .insert(tasks)
      .values({
        orgId: row.deal.borrowerOrgId,
        dealId,
        dealRef: row.deal.code,
        workflowState: "qualified",
        templateKey: "sign_mandate",
        title: "Review and sign the mandate letter",
        assigneeRole: "borrower_admin",
        required: true,
        dueAt,
        href: "/borrower/mandates",
        createdBy: ctx.principal.userId,
      })
      .returning();
    await tx.insert(slaTimers).values({ taskId: signTask!.id, orgId: row.deal.borrowerOrgId, dueAt });
    // Sending the letter is the RM's stage task.
    await tx
      .update(tasks)
      .set({ status: "done", completedAt: new Date(), completedBy: ctx.principal.userId, completionNote: `Mandate letter version ${version} sent`, assigneeUserId: ctx.principal.userId })
      .where(and(eq(tasks.dealId, dealId), eq(tasks.templateKey, "agree_mandate"), eq(tasks.status, "open")));
    await writeAudit(tx, actorOf(ctx), { action: "mandate.sent", entityType: "mandate_letter", entityId: letter!.id, after: { dealCode: row.deal.code, version, feeBps: fees.arrangement_fee_bps, feePaise, sha256: letter!.sha256 } });
    await notifyOrg(tx, row.deal.borrowerOrgId, `Mandate letter to sign for ${row.deal.code}`, "A mandate letter is ready for you to review and sign in the borrower portal under Mandate letters.", "borrower_admin");
    return letter!;
  });
}

export async function listDealMandates(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", (tx) => tx.select().from(mandateLetters).where(eq(mandateLetters.dealId, dealId)).orderBy(desc(mandateLetters.docVersion)));
}

/** The borrower's mandate letters (RLS keeps them to its own organisation). */
export async function borrowerMandates(ctx: RequestContext) {
  return read(ctx, "document.sign", async (tx) =>
    tx
      .select({ letter: mandateLetters, dealCode: deals.code, dealName: deals.name })
      .from(mandateLetters)
      .innerJoin(deals, eq(deals.id, mandateLetters.dealId))
      .where(eq(mandateLetters.borrowerOrgId, ctx.principal.activeOrgId))
      .orderBy(desc(mandateLetters.createdAt)),
  );
}

const signSchema = z.object({
  letterId: z.string().uuid(),
  fullName: z.string().trim().min(3, "Type your full name").max(120),
  confirm: z.literal(true, { message: "Tick the box to confirm you are authorised and agree to the letter" }),
});

/**
 * Mock e-sign (SPEC 8: vendor not chosen): an authorised borrower admin, with a fresh second
 * factor, signs; name, time, address and the document's SHA-256 are recorded, and the letter is
 * then write-once.
 */
export async function signMandateLetter(ctx: RequestContext, raw: z.input<typeof signSchema>) {
  const input = signSchema.parse(raw);
  if (!rolesInActiveOrg(ctx.principal).some((m) => m.roleKey === "borrower_admin")) {
    throw new DomainError("NOT_SIGNATORY", "Only the borrower's admin can sign the mandate letter");
  }
  return act(ctx, "document.sign", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [l] = await tx.select().from(mandateLetters).where(eq(mandateLetters.id, input.letterId)).for("update");
    if (!l || l.borrowerOrgId !== ctx.principal.activeOrgId) throw new DomainError("NOT_FOUND", "Mandate letter not found");
    if (l.status !== "sent") throw new DomainError("CLOSED", l.status === "signed" ? "This letter is already signed" : "This letter has been replaced by a newer version");
    const terms = await mandateTerms(tx);
    if (Date.now() > l.sentAt.getTime() + terms.validity_days * 86_400_000) throw new DomainError("EXPIRED", "This letter has expired; ask your relationship manager for a new one");
    if (sha256(l.body) !== l.sha256) throw new DomainError("TAMPERED", "The letter text does not match its fingerprint; it cannot be signed");
    const now = new Date();
    const sig = await getESign().sign({ documentSha256: l.sha256, signerName: input.fullName, signerUserId: ctx.principal.userId, ip: ctx.meta.ip ?? null });
    await tx
      .update(mandateLetters)
      .set({ status: "signed", signedAt: now, signedBy: ctx.principal.userId, signedName: input.fullName, signedIp: ctx.meta.ip ?? null, signMethod: sig.method, updatedAt: now, updatedBy: ctx.principal.userId })
      .where(eq(mandateLetters.id, l.id));
    const done = await tx
      .update(tasks)
      .set({ status: "done", completedAt: now, completedBy: ctx.principal.userId, completionNote: `Signed version ${l.docVersion}`, assigneeUserId: ctx.principal.userId })
      .where(and(eq(tasks.dealId, l.dealId), eq(tasks.templateKey, "sign_mandate"), eq(tasks.status, "open")))
      .returning({ id: tasks.id });
    for (const t of done) await tx.update(slaTimers).set({ status: "met", updatedAt: now }).where(and(eq(slaTimers.taskId, t.id), eq(slaTimers.status, "running")));
    await writeAudit(tx, actorOf(ctx), { action: "mandate.signed", entityType: "mandate_letter", entityId: l.id, after: { version: l.docVersion, sha256: l.sha256, name: input.fullName, method: sig.method, signatureRef: sig.reference } });
    return { ok: true };
  });
}
