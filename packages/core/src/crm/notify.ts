import { and, eq } from "drizzle-orm";
import { authUser, devOutbox, memberships, type Tx } from "@msme/db";

/** Emails (to the synthetic outbox in the PoC) every active user of an organisation, or those with one role. */
export async function notifyOrg(tx: Tx, orgId: string, subject: string, body: string, roleKey?: string) {
  const users = await tx
    .select({ email: authUser.email })
    .from(memberships)
    .innerJoin(authUser, eq(authUser.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active"), eq(authUser.status, "active"), roleKey ? eq(memberships.roleKey, roleKey) : undefined));
  if (users.length) await tx.insert(devOutbox).values(users.map((u) => ({ channel: "email", recipient: u.email.toLowerCase(), subject, body })));
  return users.length;
}
