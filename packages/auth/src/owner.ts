import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { writeAudit } from "@msme/audit";
import { authUser, invitations, memberships, organizations, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { emailIsLive, getEmail, hashToken, INVITE_TTL_MS } from "@msme/core";

/**
 * Owner set-up without a pre-shared password (onboarding redesign). When OWNER_EMAIL is set and
 * that person has no platform admin account yet, each deploy makes sure one open, single-use
 * invitation exists and emails its link to that address only. Only the person who controls both
 * the hosting settings and that mailbox can use it. The link expires after 72 hours; the next
 * deploy sends a fresh one if it was not used.
 */
export async function ensureOwnerInvitation(log: (o: object) => void = (o) => console.log(JSON.stringify(o))) {
  const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
  if (!email) return { status: "not_configured" as const };
  if (!emailIsLive()) {
    log({ level: "warn", msg: "OWNER_EMAIL is set but no email provider is configured (EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM), so no set-up link was sent" });
    return { status: "no_email" as const };
  }
  const name = process.env.OWNER_NAME?.trim() || email.split("@")[0]!;
  const result = await withTenant(SYSTEM_CONTEXT, async (tx) => {
    const [admin] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(authUser, eq(authUser.id, memberships.userId))
      // Any admin membership, active or not: an owner whose admin access was removed is not re-invited.
      .where(and(eq(authUser.email, email), eq(memberships.roleKey, "platform_admin")));
    if (admin) return { status: "already_admin" as const };
    const [open] = await tx
      .select({ id: invitations.id })
      .from(invitations)
      .where(and(eq(invitations.email, email), eq(invitations.roleKey, "platform_admin"), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())));
    if (open) return { status: "invitation_open" as const };
    let [platform] = await tx.select().from(organizations).where(eq(organizations.type, "platform")).orderBy(asc(organizations.createdAt)).limit(1);
    if (!platform) {
      [platform] = await tx.insert(organizations).values({ type: "platform", name: "Arranger", isSynthetic: false }).returning();
      await writeAudit(tx, { userId: null, orgId: platform!.id }, { action: "org.created", entityType: "organization", entityId: platform!.id, after: { name: "Arranger", type: "platform", reason: "owner set-up" } });
    }
    const token = randomBytes(32).toString("base64url");
    const [inv] = await tx
      .insert(invitations)
      .values({ orgId: platform!.id, email, name, roleKey: "platform_admin", tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITE_TTL_MS) })
      .returning();
    await writeAudit(tx, { userId: null, orgId: platform!.id }, { action: "invitation.created", entityType: "invitation", entityId: inv!.id, after: { email, roleKey: "platform_admin", reason: "owner set-up from OWNER_EMAIL at deploy" } });
    return { status: "sent" as const, token, invitationId: inv!.id, orgName: platform!.name };
  });
  if (result.status !== "sent") return { status: result.status };
  const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  try {
    await getEmail().send({
      to: email,
      subject: "Set up your administrator account",
      text: `Hello ${name},\n\nThis link sets up your own administrator account for ${result.orgName} on the MSME syndication platform. It works once and expires in 72 hours:\n${base}/invite/${result.token}\n\nYou will choose a password and then a passkey or authenticator app. If you were not expecting this, ignore it; nothing happens unless the link is used.`,
    });
  } catch (err) {
    // Nobody received the link, and only its hash is kept, so withdraw it: the next deploy then sends a new one
    // instead of waiting 72 hours for an invitation nobody can use.
    await withTenant(SYSTEM_CONTEXT, (tx) => tx.update(invitations).set({ revokedAt: new Date(), updatedAt: new Date() }).where(eq(invitations.id, result.invitationId)));
    log({ level: "error", msg: "owner set-up link could not be emailed; it was withdrawn and the next deploy will try again", error: err instanceof Error ? err.message : String(err) });
    return { status: "email_failed" as const };
  }
  log({ level: "info", msg: "owner set-up link emailed" });
  return { status: "sent" as const };
}
