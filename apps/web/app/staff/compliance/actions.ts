"use server";
import { revalidatePath } from "next/cache";
import { checkPartner, placeLegalHold, releaseLegalHold, reviewScreening, reviewVendor, screenBorrower, updateDataRequest, updateGrievance } from "@msme/core";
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

export async function dataRequestAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => updateDataRequest(ctx, { requestId: str(fd, "requestId"), status: str(fd, "status") as "in_progress", response: str(fd, "response") || undefined }), "Request updated");
  if (r.ok) revalidatePath("/staff/compliance");
  return r;
}

export async function holdAction(_: unknown, fd: FormData) {
  const [entityType, entityId] = str(fd, "target").split(":");
  const r = await runAction((ctx) => placeLegalHold(ctx, { entityType: entityType as "deal", entityId: entityId ?? "", reason: str(fd, "reason") }), "Legal hold placed");
  if (r.ok) revalidatePath("/staff/compliance");
  return r;
}

export async function releaseHoldAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => releaseLegalHold(ctx, { holdId: str(fd, "holdId"), note: str(fd, "note") }), "Legal hold released");
  if (r.ok) revalidatePath("/staff/compliance");
  return r;
}

export async function vendorAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => reviewVendor(ctx, { vendorId: str(fd, "vendorId"), dueDiligence: str(fd, "dueDiligence") as "done", contractSigned: fd.get("contractSigned") === "on", dpaSigned: fd.get("dpaSigned") === "on", lastReviewedOn: str(fd, "lastReviewedOn") || undefined, notes: str(fd, "notes") || undefined }), "Vendor review saved");
  if (r.ok) revalidatePath("/staff/compliance");
  return r;
}
