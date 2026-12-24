import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@msme/audit";
import { covenantWaivers, deals, disbursements, monitoringAlerts, organizations, SYSTEM_CONTEXT, waiverConsents, withTenant } from "@msme/db";
import { act, actorOf, DomainError, read, type RequestContext } from "../context";
import { notifyRole } from "../controls/exceptions";
import { notifyOrg } from "../crm/notify";

const requestSchema = z.object({ alertId: z.string().uuid(), reason: z.string().trim().min(30, "Explain the breach and why a waiver is proposed (at least 30 characters)").max(4000) });

/**
 * Asks every lender that funded the deal to consent to waiving a covenant breach (CR-7, LEN-4).
 * The breach alert stays open until all of them consent; one refusal ends the request.
 */
export async function requestWaiver(ctx: RequestContext, raw: z.input<typeof requestSchema>) {
  const input = requestSchema.parse(raw);
  const out = await act(ctx, "monitoring.manage", {}, async (tx) => {
    const [alert] = await tx.select().from(monitoringAlerts).where(eq(monitoringAlerts.id, input.alertId)).for("update");
    if (!alert || alert.kind !== "covenant_breach" || alert.status !== "open") throw new DomainError("NOT_FOUND", "Only an open covenant breach can be waived");
    const [pending] = await tx.select({ id: covenantWaivers.id }).from(covenantWaivers).where(and(eq(covenantWaivers.alertId, alert.id), eq(covenantWaivers.status, "awaiting_lenders")));
    if (pending) throw new DomainError("ALREADY_REQUESTED", "A waiver request for this breach is already with the lenders");
    const funded = await tx.selectDistinct({ lenderOrgId: disbursements.lenderOrgId }).from(disbursements).where(eq(disbursements.dealId, alert.dealId));
    if (!funded.length) throw new DomainError("NO_LENDERS", "No lender has funded this deal");
    const [w] = await tx.insert(covenantWaivers).values({ dealId: alert.dealId, alertId: alert.id, reason: input.reason, requestedBy: ctx.principal.userId }).returning();
    await tx.insert(waiverConsents).values(funded.map((f) => ({ waiverId: w!.id, lenderOrgId: f.lenderOrgId })));
    const [deal] = await tx.select({ code: deals.code }).from(deals).where(eq(deals.id, alert.dealId));
    await writeAudit(tx, actorOf(ctx), { action: "waiver.requested", entityType: "deal", entityId: alert.dealId, after: { waiverId: w!.id, alertId: alert.id, lenders: funded.length } });
    return { waiver: w!, lenders: funded.map((f) => f.lenderOrgId), code: deal?.code ?? "" };
  });
  await withTenant(SYSTEM_CONTEXT, async (tx) => {
    for (const org of out.lenders) await notifyOrg(tx, org, `Waiver requested on ${out.code}`, `The arranger asks for your consent to waive a covenant breach on ${out.code}. Read the reason and give or refuse consent in the portfolio section of the lender portal. Every funding lender must consent.`);
  });
  return out.waiver;
}

const decideSchema = z.object({ waiverId: z.string().uuid(), decision: z.enum(["consent", "refuse"]), note: z.string().trim().max(2000).optional() });

/** A funding lender gives or refuses consent. When every lender has consented the breach is closed as waived. */
export async function decideWaiver(ctx: RequestContext, raw: z.input<typeof decideSchema>) {
  const input = decideSchema.parse(raw);
  if (input.decision === "refuse" && (input.note ?? "").length < 10) throw new DomainError("REASON_REQUIRED", "Say why you refuse (at least 10 characters); the arranger and the other lenders rely on it");
  await act(ctx, "waiver.consent", { orgId: ctx.principal.activeOrgId }, async (tx) => {
    const [c] = await tx.select().from(waiverConsents).where(and(eq(waiverConsents.waiverId, input.waiverId), eq(waiverConsents.lenderOrgId, ctx.principal.activeOrgId)));
    if (!c) throw new DomainError("NOT_FOUND", "Your organisation has not been asked about this waiver");
    if (c.decision !== "pending") throw new DomainError("DECIDED", "Your organisation has already answered");
    await tx.update(waiverConsents).set({ decision: input.decision, decidedBy: ctx.principal.userId, decidedAt: new Date(), note: input.note ?? null }).where(eq(waiverConsents.id, c.id));
    await writeAudit(tx, actorOf(ctx), { action: `waiver.${input.decision}`, entityType: "waiver", entityId: input.waiverId, after: { note: input.note ?? null } });
  });
  // The outcome is the platform's record, settled with its own access once the lender's answer is in.
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [w] = await tx.select().from(covenantWaivers).where(eq(covenantWaivers.id, input.waiverId)).for("update");
    if (!w || w.status !== "awaiting_lenders") return { status: w?.status ?? "unknown" };
    const all = await tx.select().from(waiverConsents).where(eq(waiverConsents.waiverId, w.id));
    const refused = all.some((a) => a.decision === "refuse");
    const consented = all.every((a) => a.decision === "consent");
    if (!refused && !consented) return { status: w.status };
    const status = refused ? "refused" : "approved";
    const now = new Date();
    await tx.update(covenantWaivers).set({ status, decidedAt: now }).where(eq(covenantWaivers.id, w.id));
    if (status === "approved") await tx.update(monitoringAlerts).set({ status: "closed", closedNote: `Waived with the consent of all ${all.length} funding lender(s)`, closedAt: now }).where(eq(monitoringAlerts.id, w.alertId));
    const [deal] = await tx.select({ code: deals.code }).from(deals).where(eq(deals.id, w.dealId));
    await notifyRole(tx, "portfolio_analyst", `Waiver ${status} on ${deal?.code ?? ""}`, status === "approved" ? "Every funding lender consented; the breach is closed as waived." : "A funding lender refused the waiver; the breach stays open.");
    await writeAudit(tx, { userId: null, orgId: null }, { action: `waiver.${status}`, entityType: "deal", entityId: w.dealId, after: { waiverId: w.id, lenders: all.length } });
    return { status };
  });
}

/** Waivers on one deal, with each lender's answer, for staff. */
export async function dealWaivers(ctx: RequestContext, dealId: string) {
  return read(ctx, "deal.view", async (tx) => {
    const ws = await tx.select().from(covenantWaivers).where(eq(covenantWaivers.dealId, dealId)).orderBy(desc(covenantWaivers.requestedAt));
    const answers = ws.length ? await tx.select({ c: waiverConsents, lender: organizations.name }).from(waiverConsents).innerJoin(organizations, eq(organizations.id, waiverConsents.lenderOrgId)).where(inArray(waiverConsents.waiverId, ws.map((w) => w.id))) : [];
    return ws.map((w) => ({ ...w, answers: answers.filter((a) => a.c.waiverId === w.id).map((a) => ({ lender: a.lender, decision: a.c.decision, note: a.c.note, decidedAt: a.c.decidedAt })) }));
  });
}

/** Waivers a lender has been asked about. */
export async function lenderWaivers(ctx: RequestContext) {
  return read(ctx, "deal_room.view", async (tx) => {
    const mine = await tx.select({ c: waiverConsents, w: covenantWaivers }).from(waiverConsents).innerJoin(covenantWaivers, eq(covenantWaivers.id, waiverConsents.waiverId)).where(eq(waiverConsents.lenderOrgId, ctx.principal.activeOrgId)).orderBy(desc(covenantWaivers.requestedAt));
    const ids = [...new Set(mine.map((m) => m.w.dealId))];
    const names = ids.length ? await withTenant(SYSTEM_CONTEXT, (t) => t.select({ id: deals.id, code: deals.code, name: deals.name }).from(deals).where(inArray(deals.id, ids))) : [];
    return mine.map((m) => ({ waiverId: m.w.id, deal: names.find((n) => n.id === m.w.dealId) ?? null, reason: m.w.reason, status: m.w.status, requestedAt: m.w.requestedAt, myDecision: m.c.decision, myNote: m.c.note }));
  });
}
