"use server";
import { revalidatePath } from "next/cache";
import { acceptTermSheet, acknowledgeKfs, answerQuestion, decideLender } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const done = <T,>(r: T & { ok: boolean }) => {
  if (r.ok) {
    revalidatePath("/borrower/lenders");
    revalidatePath("/tasks");
  }
  return r;
};
export async function decideAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => decideLender(ctx, { dealLenderId: str(fd, "dealLenderId"), decision: str(fd, "decision") as "approve" | "exclude", note: str(fd, "note") || undefined }), "Saved."));
}
export async function answerAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => answerQuestion(ctx, { questionId: str(fd, "questionId"), answer: str(fd, "answer") }), "Answer sent to the arranger."));
}
export async function acceptAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => acceptTermSheet(ctx, { termSheetId: str(fd, "termSheetId"), fullName: str(fd, "fullName"), confirm: fd.get("confirm") === "on" }), "Term sheet accepted."));
}
export async function acknowledgeKfsAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => acknowledgeKfs(ctx, str(fd, "kfsId")), "Acknowledged. You can now accept the term sheet."));
}
