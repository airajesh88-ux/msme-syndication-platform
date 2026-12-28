"use server";
import { revalidatePath } from "next/cache";
import { proposeExecutive } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function proposeExecutiveAction(_: unknown, fd: FormData) {
  const r = await runAction(async (ctx) => {
    const res = await proposeExecutive(ctx, { email: str(fd, "email"), name: str(fd, "name"), title: str(fd, "title"), reason: str(fd, "reason") });
    return res.kind;
  });
  if (r.ok) {
    r.message =
      r.data === "existing_account"
        ? "Sent for approval. This person already has an account; once a second person approves it under Admin, Approvals, they get the C-level role at their next sign-in."
        : "Sent for approval. Once a second person approves it under Admin, Approvals, the invitation is emailed to them. They set a password and a passkey or authenticator app.";
    revalidatePath("/staff/executives");
  }
  return r;
}
