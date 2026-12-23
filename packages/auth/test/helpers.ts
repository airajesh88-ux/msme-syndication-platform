import { eq } from "drizzle-orm";
import { authUser, getDb, organizations } from "@msme/db";
import { loadPrincipal, type RequestContext } from "@msme/core";

export async function userId(email: string) {
  const [u] = await getDb().select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email));
  if (!u) throw new Error(`no user ${email}`);
  return u.id;
}
export async function orgId(name: string) {
  const [o] = await getDb().select({ id: organizations.id }).from(organizations).where(eq(organizations.name, name));
  return o!.id;
}
export async function ctxFor(email: string, opts: { mfa?: boolean } = {}): Promise<RequestContext> {
  const p = await loadPrincipal({ userId: await userId(email), mfaVerifiedAt: opts.mfa === false ? null : new Date() });
  if (!p) throw new Error(`no principal for ${email}`);
  return { principal: p, meta: { requestId: "test", ip: "127.0.0.1" } };
}

/** Drizzle wraps driver errors; the Postgres message is on the cause. */
export async function dbError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return `${err.message ?? ""} ${err.cause?.message ?? ""}`;
  }
  throw new Error("expected a database error");
}
