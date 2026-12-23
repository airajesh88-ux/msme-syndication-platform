import { asc, eq, sql } from "drizzle-orm";
import { ORG_TYPES, memberships, organizations } from "@msme/db";
import { writeAudit } from "@msme/audit";
import { z } from "zod";
import { act, actorOf, DomainError, type RequestContext } from "../context";

export async function listOrgs(ctx: RequestContext) {
  return act(ctx, "user.view", {}, (tx) =>
    tx
      .select({
        id: organizations.id,
        name: organizations.name,
        type: organizations.type,
        status: organizations.status,
        isSynthetic: organizations.isSynthetic,
        members: sql<number>`(select count(*)::int from ${memberships} m where m.org_id = ${organizations.id} and m.status = 'active')`,
      })
      .from(organizations)
      .orderBy(asc(organizations.type), asc(organizations.name)),
  );
}

export async function createOrg(ctx: RequestContext, raw: { name: string; type: string }) {
  const input = z.object({ name: z.string().trim().min(2).max(200), type: z.enum(ORG_TYPES) }).parse(raw);
  if (input.type === "platform") throw new DomainError("BAD_TYPE", "There is only one platform organisation");
  return act(ctx, "org.create", {}, async (tx) => {
    const [org] = await tx.insert(organizations).values({ ...input, isSynthetic: true, createdBy: ctx.principal.userId, updatedBy: ctx.principal.userId }).returning();
    await writeAudit(tx, actorOf(ctx), { action: "org.created", entityType: "organization", entityId: org!.id, after: org });
    return org!;
  });
}

export async function setOrgStatus(ctx: RequestContext, orgId: string, status: "active" | "suspended", reason: string) {
  if (reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Give a reason");
  return act(ctx, "org.update", {}, async (tx) => {
    const [before] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    if (!before) throw new DomainError("NOT_FOUND", "Organisation not found");
    if (before.type === "platform") throw new DomainError("BAD_TYPE", "The platform organisation cannot be suspended");
    const [after] = await tx.update(organizations).set({ status, updatedAt: new Date(), updatedBy: ctx.principal.userId, version: before.version + 1 }).where(eq(organizations.id, orgId)).returning();
    await writeAudit(tx, actorOf(ctx), { action: `org.${status}`, entityType: "organization", entityId: orgId, before, after: { ...after, reason } });
    return after!;
  });
}
