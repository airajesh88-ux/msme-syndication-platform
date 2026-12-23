"use server";
import { headers } from "next/headers";
import { acceptInvitation, sendInvitationCode } from "@msme/auth";
import { DomainError } from "@msme/core";

export async function sendCodeAction(token: string) {
  try {
    await sendInvitationCode(token);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof DomainError ? e.message : "Could not send the code" };
  }
}

export async function acceptAction(token: string, password: string, code?: string) {
  try {
    await acceptInvitation({ token, password, code, headers: await headers() });
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof DomainError ? e.message : "Could not accept the invitation" };
  }
}
