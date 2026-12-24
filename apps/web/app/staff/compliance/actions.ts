"use server";
import { revalidatePath } from "next/cache";
import { checkPartner, reviewScreening, screenBorrower, updateGrievance } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const done = <T,>(r: T & { ok: boolean }) => {
  if (r.ok) revalidatePath("/staff/compliance");
  return r;
};
export async function grievanceAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => updateGrievance(ctx, { grievanceId: str(fd, "grievanceId"), status: str(fd, "status") as "in_progress" | "resolved", resolution: str(fd, "resolution") || undefined }), "Saved."));
}
export async function screenAction(_: unknown, fd: FormData) {
  return done(await runAction(async (ctx) => {
    const r = await screenBorrower(ctx, str(fd, "orgId"));
    return r;
  }, "Screening run."));
}
export async function reviewAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => reviewScreening(ctx, { screeningId: str(fd, "screeningId"), decision: str(fd, "decision") as "cleared" | "confirmed", note: str(fd, "note") }), "Decision recorded."));
}

export async function partnerCheckAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => checkPartner(ctx, { partnerId: str(fd, "partnerId"), decision: str(fd, "decision") as "verified" | "failed", note: str(fd, "note") }), "Recorded."));
}
