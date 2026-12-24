"use server";
import { revalidatePath } from "next/cache";
import { askQuestion, confirmDisbursement, declineOpportunity, signNda, submitCommitment } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const done = <T,>(r: T & { ok: boolean }, id?: string) => {
  if (r.ok) {
    revalidatePath("/lender/deals");
    if (id) revalidatePath(`/lender/deals/${id}`);
  }
  return r;
};
export async function ndaAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => signNda(ctx, { dealLenderId: str(fd, "dealLenderId"), fullName: str(fd, "fullName"), confirm: fd.get("confirm") === "on" }), "Signed. The deal room is open."));
}
export async function declineAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => declineOpportunity(ctx, { dealLenderId: str(fd, "dealLenderId"), reason: str(fd, "reason") }), "Declined."));
}
export async function askAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(await runAction((ctx) => askQuestion(ctx, { dealId: id, question: str(fd, "question") }), "Question sent."), id);
}
export async function commitAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(
    await runAction((ctx) => submitCommitment(ctx, { dealId: id, amountRupees: str(fd, "amountRupees"), ratePct: str(fd, "ratePct"), tenorMonths: str(fd, "tenorMonths"), conditions: str(fd, "conditions") || undefined, status: str(fd, "status") as "indicative" | "firm" | "withdrawn", withdrawnReason: str(fd, "withdrawnReason") || undefined }), "Commitment saved."),
    id,
  );
}

export async function disburseAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction((ctx) => confirmDisbursement(ctx, { dealId: id, amountRupees: str(fd, "amountRupees"), disbursedOn: str(fd, "disbursedOn"), reference: str(fd, "reference") }));
  if (!r.ok) return r;
  revalidatePath(`/lender/deals/${id}`);
  return { ok: true as const, message: "Disbursement confirmed. Thank you." };
}
