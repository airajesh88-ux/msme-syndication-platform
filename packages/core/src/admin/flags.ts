import { and, eq, isNull } from "drizzle-orm";
import { FEATURE_FLAGS, type FeatureFlagKey } from "@msme/config";
import { writeAudit } from "@msme/audit";
import { featureFlags, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { act, actorOf, DomainError, type RequestContext } from "../context";

const env = () => process.env.APP_ENV ?? "local";

export async function listFlags(ctx: RequestContext) {
  return act(ctx, "admin.access", {}, async (tx) => {
    const rows = await tx.select().from(featureFlags);
    return Object.entries(FEATURE_FLAGS).map(([key, description]) => ({
      key,
      description,
      rows: rows.filter((r) => r.key === key),
    }));
  });
}

export async function setFlag(ctx: RequestContext, input: { key: string; environment?: string; orgId?: string | null; enabled: boolean }) {
  if (!(input.key in FEATURE_FLAGS)) throw new DomainError("BAD_FLAG", "Unknown feature flag");
  const environment = input.environment ?? env();
  return act(ctx, "feature_flag.change", {}, async (tx) => {
    const where = and(eq(featureFlags.key, input.key), eq(featureFlags.environment, environment), input.orgId ? eq(featureFlags.orgId, input.orgId) : isNull(featureFlags.orgId));
    const [before] = await tx.select().from(featureFlags).where(where);
    let after;
    if (before) {
      [after] = await tx.update(featureFlags).set({ enabled: input.enabled, updatedAt: new Date(), updatedBy: ctx.principal.userId, version: before.version + 1 }).where(eq(featureFlags.id, before.id)).returning();
    } else {
      [after] = await tx.insert(featureFlags).values({ key: input.key, environment, orgId: input.orgId ?? null, enabled: input.enabled, createdBy: ctx.principal.userId, updatedBy: ctx.principal.userId }).returning();
    }
    await writeAudit(tx, actorOf(ctx), { action: "feature_flag.changed", entityType: "feature_flag", entityId: `${input.key}@${environment}`, before: before ?? null, after });
    return after;
  });
}

const DEFAULTS: Record<FeatureFlagKey, boolean> = {
  "auth.passkeys": true,
  "auth.staff_sso": false,
  "auth.borrower_otp": true,
  "auth.self_signup": true,
  "admin.ip_allowlist": false,
  "integrations.live_adapters": false,
};

/** Org-specific value wins over the environment-wide value, which wins over the default. */
export async function isFlagEnabled(key: FeatureFlagKey, orgId?: string | null): Promise<boolean> {
  return withTenant(SYSTEM_CONTEXT, async (tx) => {
    const rows = await tx.select().from(featureFlags).where(and(eq(featureFlags.key, key), eq(featureFlags.environment, env())));
    const org = orgId ? rows.find((r) => r.orgId === orgId) : undefined;
    const global = rows.find((r) => r.orgId === null);
    return org?.enabled ?? global?.enabled ?? DEFAULTS[key];
  });
}
