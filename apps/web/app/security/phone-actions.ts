"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { confirmPhoneEnrolment, PhoneError, removePhone, startPhoneEnrolment } from "@msme/auth";
import { logger } from "@msme/core";
import { requireSession } from "@/lib/session";
import { str } from "@/lib/actions";

type Result = { ok: true; message: string } | { ok: false; error: string; stepUp?: boolean };

async function guarded(fn: (h: Headers) => Promise<string>): Promise<Result> {
  await requireSession();
  try {
    const message = await fn(await headers());
    revalidatePath("/security");
    return { ok: true, message };
  } catch (e) {
    if (e instanceof PhoneError) return { ok: false, error: e.message, stepUp: e.code === "STEP_UP" };
    logger.error("phone sign-in step failed", { error: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "Something went wrong. The error has been logged." };
  }
}

export async function sendPhoneCode(_: unknown, fd: FormData) {
  return guarded(async (h) => `Code sent by SMS to the number ending ${(await startPhoneEnrolment(h, str(fd, "phone"))).last4}.`);
}
export async function confirmPhoneCode(_: unknown, fd: FormData) {
  return guarded(async (h) => `Saved. You can sign in with a code sent to the number ending ${(await confirmPhoneEnrolment(h, str(fd, "code"))).last4}.`);
}
export async function dropPhone(_: unknown, _fd: FormData) {
  return guarded(async (h) => {
    await removePhone(h);
    return "Mobile number removed.";
  });
}
