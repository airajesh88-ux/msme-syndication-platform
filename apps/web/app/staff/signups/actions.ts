"use server";
import { revalidatePath } from "next/cache";
import { approveSignup, rejectSignup } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function approveSignupAction(_: unknown, fd: FormData) {
  const r = await runAction(async (ctx) => {
    const res = await approveSignup(ctx, { id: str(fd, "id"), reason: str(fd, "reason") });
    return "sole" in res ? "sole" : res.status;
  });
  if (r.ok) {
    r.message =
      r.data === "sole"
        ? "Approved. As a C-level executive you approved this alone; it is in the audit log and risk and compliance have been told. The applicant can now sign in."
        : r.data === "approved"
          ? "Approved. The partner can sign in and accept their referral agreement."
          : "Sent for a second check. A platform admin, risk and compliance, or a C-level executive approves it.";
    revalidatePath("/staff/signups");
  }
  return r;
}

export async function rejectSignupAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => rejectSignup(ctx, { id: str(fd, "id"), reason: str(fd, "reason") }), "Turned down. The applicant has been told why.");
  if (r.ok) revalidatePath("/staff/signups");
  return r;
}
