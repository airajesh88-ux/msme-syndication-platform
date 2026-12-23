import { and, desc, eq, lte, max } from "drizzle-orm";
import { writeAudit } from "@msme/audit";
import { configItems, configVersions, type Tx } from "@msme/db";
import { z } from "zod";
import { createChangeRequestTx, registerChangeType } from "../change-requests";
import { act, actorOf, DomainError, type RequestContext } from "../context";
import { CONFIG_SCHEMAS, type ConfigSchemaName } from "./schemas";

async function itemOrThrow(tx: Tx, key: string) {
  const [item] = await tx.select().from(configItems).where(eq(configItems.key, key));
  if (!item) throw new DomainError("NOT_FOUND", `Unknown configuration ${key}`);
  return item;
}

export function validateConfigValue(schemaName: string, value: unknown) {
  const schema = CONFIG_SCHEMAS[schemaName as ConfigSchemaName];
  if (!schema) throw new DomainError("BAD_SCHEMA", `No schema ${schemaName}`);
  const r = schema.safeParse(value);
  if (!r.success) throw new DomainError("INVALID_CONFIG", r.error.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; "));
  return r.data;
}

/** Effective approved version at a moment (default now). */
export async function getEffectiveConfigTx(tx: Tx, key: string, at = new Date()) {
  const [v] = await tx
    .select()
    .from(configVersions)
    .where(and(eq(configVersions.key, key), eq(configVersions.status, "approved"), lte(configVersions.effectiveFrom, at)))
    .orderBy(desc(configVersions.effectiveFrom), desc(configVersions.version))
    .limit(1);
  return v ?? null;
}

export async function listConfig(ctx: RequestContext) {
  return act(ctx, "config.view", {}, async (tx) => {
    const items = await tx.select().from(configItems);
    return Promise.all(
      items.map(async (i) => ({
        ...i,
        effective: await getEffectiveConfigTx(tx, i.key),
        versions: await tx.select().from(configVersions).where(eq(configVersions.key, i.key)).orderBy(desc(configVersions.version)),
      })),
    );
  });
}

const proposeSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  effectiveFrom: z.coerce.date(),
  reason: z.string().trim().min(5).max(500),
});

export async function proposeConfigChange(ctx: RequestContext, raw: z.input<typeof proposeSchema>) {
  const input = proposeSchema.parse(raw);
  return act(ctx, "config.change", {}, async (tx) => {
    const item = await itemOrThrow(tx, input.key);
    const value = validateConfigValue(item.schemaName, input.value);
    if (input.effectiveFrom.getTime() < Date.now() - 60_000) throw new DomainError("PAST_DATE", "The effective date cannot be in the past");
    const [{ v } = { v: 0 }] = await tx.select({ v: max(configVersions.version) }).from(configVersions).where(eq(configVersions.key, input.key));
    const version = (v ?? 0) + 1;
    const current = await getEffectiveConfigTx(tx, input.key);
    const cr = await createChangeRequestTx(tx, ctx, {
      type: "config.change",
      summary: `${item.description}: version ${version}`,
      payload: { key: input.key, version, value, effectiveFrom: input.effectiveFrom.toISOString(), previous: current?.value ?? null },
      reason: input.reason,
    });
    await tx.insert(configVersions).values({
      key: input.key,
      version,
      value: value as object,
      effectiveFrom: input.effectiveFrom,
      status: "pending",
      changeRequestId: cr.id,
      createdBy: ctx.principal.userId,
    });
    return cr;
  });
}

registerChangeType("config.change", {
  maker: "config.change",
  apply: async (tx, p: { key: string; version: number }, cr, ctx) => {
    const [before] = await tx.select().from(configVersions).where(and(eq(configVersions.key, p.key), eq(configVersions.version, p.version)));
    if (!before || before.status !== "pending") throw new DomainError("NOT_PENDING", "Version is not pending");
    const [after] = await tx
      .update(configVersions)
      .set({ status: "approved", approvedBy: ctx.principal.userId, approvedAt: new Date() })
      .where(eq(configVersions.id, before.id))
      .returning();
    await writeAudit(tx, actorOf(ctx), { action: "config.approved", entityType: "config", entityId: `${p.key}@${p.version}`, before, after });
    return { key: p.key, version: p.version, changeRequestId: cr.id };
  },
  onReject: async (tx, p: { key: string; version: number }) => {
    await tx.update(configVersions).set({ status: "rejected" }).where(and(eq(configVersions.key, p.key), eq(configVersions.version, p.version), eq(configVersions.status, "pending")));
  },
});

/** Field-by-field diff for the configuration centre's diff view. */
export function diffConfig(a: unknown, b: unknown, path = ""): { path: string; from: unknown; to: unknown }[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const isObj = (x: unknown) => x !== null && typeof x === "object" && !Array.isArray(x);
  if (isObj(a) && isObj(b)) {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    return [...keys].sort().flatMap((k) => diffConfig((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k));
  }
  return [{ path: path || "(value)", from: a, to: b }];
}
