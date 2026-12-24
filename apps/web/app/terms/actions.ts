"use server";
import { redirect } from "next/navigation";
import { acceptPlatformTerms, DomainError } from "@msme/core";
import { getSessionState, requestMeta } from "@/lib/session";

/** The person presses the button themselves; we record the version they were shown. */
export async function acceptTermsAction(_: unknown, fd: FormData) {
  const s = await getSessionState();
  if (s.kind !== "terms") redirect("/");
  const version = String(fd.get("version") ?? "");
  const meta = await requestMeta();
  try {
    await acceptPlatformTerms({ userId: s.user.id, version, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null });
  } catch (err) {
    if (err instanceof DomainError) return { ok: false as const, error: err.message, code: err.code };
    throw err;
  }
  redirect("/");
}
