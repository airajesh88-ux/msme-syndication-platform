"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { acceptPlatformTerms, DomainError, logger, restartMySignup, saveMySignup, submitMySignup, withdrawMySignup } from "@msme/core";
import type { ActionResult } from "@/lib/actions";
import { getSessionState, requestMeta } from "@/lib/session";

/** Every step on /welcome belongs to the signed-in applicant only. */
async function applicant() {
  const s = await getSessionState();
  if (s.kind !== "applicant") redirect("/");
  return { userId: s.user.id, meta: await requestMeta() };
}

async function run(fn: () => Promise<unknown>, message?: string): Promise<ActionResult> {
  try {
    await fn();
    revalidatePath("/welcome");
    return { ok: true, message };
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof ZodError) return { ok: false, error: e.issues.map((i) => i.message).join("; "), code: "INVALID" };
    logger.error("welcome step failed", { error: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "Something went wrong. The error has been logged." };
  }
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const DETAIL_KEYS = ["city", "sector", "turnoverBand", "amountRupees", "purpose", "lenderType", "website", "note", "partnerKind"];

export async function saveDetailsAction(_: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const a = await applicant();
  const details: Record<string, string> = {};
  for (const k of DETAIL_KEYS) if (fd.has(k)) details[k] = str(fd, k);
  return run(() => saveMySignup(a.userId, { orgName: str(fd, "orgName"), contactName: str(fd, "contactName"), details }, a.meta), "Saved. You can change these until you send your profile.");
}

export async function acceptWelcomeTermsAction(_: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const a = await applicant();
  return run(() => acceptPlatformTerms({ userId: a.userId, version: str(fd, "version"), ip: a.meta.ip ?? null, userAgent: a.meta.userAgent ?? null }));
}

export async function submitAction(_: ActionResult | null): Promise<ActionResult> {
  const a = await applicant();
  return run(() => submitMySignup(a.userId, a.meta), "Sent. We will email you when it has been reviewed.");
}

export async function withdrawAction(_: ActionResult | null): Promise<ActionResult> {
  const a = await applicant();
  return run(() => withdrawMySignup(a.userId, a.meta));
}

export async function restartAction(_: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const a = await applicant();
  return run(() => restartMySignup(a.userId, str(fd, "profileType") as never, a.meta));
}
