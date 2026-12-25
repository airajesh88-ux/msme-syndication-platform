"use server";
import { headers } from "next/headers";
import { completeSignup, startSignup } from "@msme/auth";
import { DomainError, logger } from "@msme/core";
import { requestMeta } from "@/lib/session";

type Result = { ok: true } | { ok: false; error: string };

function fail(e: unknown, fallback: string): Result {
  if (e instanceof DomainError) return { ok: false, error: e.message };
  logger.error("sign-up step failed", { error: e instanceof Error ? e.message : String(e) });
  return { ok: false, error: fallback };
}

/** Step 1: email a code (the answer is the same whether or not the address already has an account). */
export async function sendSignupCodeAction(email: string, trap: string): Promise<Result> {
  try {
    const meta = await requestMeta();
    await startSignup({ email, ip: meta.ip, trap });
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not send the code. Try again in a minute.");
  }
}

/** Step 2: create the account with the code, then sign in. */
export async function createAccountAction(input: { email: string; code: string; name: string; orgName: string; password: string; profileType: string }): Promise<Result> {
  try {
    await completeSignup({ ...input, headers: await headers() });
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not create the account. Try again.");
  }
}
