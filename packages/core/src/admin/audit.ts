import { and, desc, eq, gte, ilike, lte, lt } from "drizzle-orm";
import { verifyAuditChain, writeAudit } from "@msme/audit";
import { auditEvents } from "@msme/db";
import { z } from "zod";
import { act, actorOf, type RequestContext } from "../context";

export const auditFilterSchema = z.object({
  actorUserId: z.string().uuid().optional(),
  entityType: z.string().max(60).optional(),
  entityId: z.string().max(120).optional(),
  action: z.string().max(80).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  beforeSeq: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

function where(f: z.infer<typeof auditFilterSchema>) {
  return and(
    f.actorUserId ? eq(auditEvents.actorUserId, f.actorUserId) : undefined,
    f.entityType ? eq(auditEvents.entityType, f.entityType) : undefined,
    f.entityId ? eq(auditEvents.entityId, f.entityId) : undefined,
    // Escape LIKE wildcards rather than strip them, since action names contain underscores (auth.sign_in).
    f.action ? ilike(auditEvents.action, `${f.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined,
    f.from ? gte(auditEvents.occurredAt, f.from) : undefined,
    f.to ? lte(auditEvents.occurredAt, f.to) : undefined,
    f.beforeSeq ? lt(auditEvents.seq, f.beforeSeq) : undefined,
  );
}

export async function searchAudit(ctx: RequestContext, raw: z.input<typeof auditFilterSchema>) {
  const f = auditFilterSchema.parse(raw);
  return act(ctx, "audit.read", {}, (tx) => tx.select().from(auditEvents).where(where(f)).orderBy(desc(auditEvents.seq)).limit(f.limit));
}

export async function verifyChainNow(ctx: RequestContext) {
  return act(ctx, "audit.verify", {}, async (tx) => {
    const breaks = await verifyAuditChain(tx);
    await writeAudit(tx, actorOf(ctx), { action: "audit.chain_verified", entityType: "audit_log", after: { intact: breaks.length === 0, breaks: breaks.slice(0, 20) } });
    return breaks;
  });
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection and quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** Export needs step-up and is itself logged (SPEC 5.6). */
export async function exportAudit(ctx: RequestContext, raw: z.input<typeof auditFilterSchema>) {
  const f = auditFilterSchema.parse({ ...raw, limit: 500 });
  return act(ctx, "audit.export", {}, async (tx) => {
    const rows = await tx.select().from(auditEvents).where(where(f)).orderBy(desc(auditEvents.seq)).limit(f.limit);
    await writeAudit(tx, actorOf(ctx), { action: "audit.exported", entityType: "audit_log", after: { filters: f, rows: rows.length } });
    const cols = ["seq", "occurredAt", "actorUserId", "actorOrgId", "action", "entityType", "entityId", "before", "after", "ip", "requestId", "prevHash", "hash"] as const;
    return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c] instanceof Date ? (r[c] as Date).toISOString() : r[c])).join(","))].join("\n");
  });
}
