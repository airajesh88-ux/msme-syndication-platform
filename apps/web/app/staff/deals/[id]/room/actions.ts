"use server";
import { revalidatePath } from "next/cache";
import { allocate, approveTermChanges, dropLender, issueTermSheet, releaseAnswer, runMatching, sendTeasers, shareInRoom, shortlistLenders } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const refresh = (id: string) => revalidatePath(`/staff/deals/${id}/room`);
const done = <T,>(id: string, r: T & { ok: boolean }) => {
  if (r.ok) refresh(id);
  return r;
};

export async function matchAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => runMatching(ctx, id), "Matching run."));
}
export async function shortlistAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const lenderIds = fd.getAll("lenderId").map(String);
  return done(id, await runAction((ctx) => shortlistLenders(ctx, { dealId: id, lenderIds }), "Sent to the borrower for approval."));
}
export async function teaserAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => sendTeasers(ctx, id), "Teasers sent."));
}
export async function shareAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const what = str(fd, "what");
  return done(id, await runAction((ctx) => shareInRoom(ctx, what === "memo" ? { dealId: id, memo: true } : { dealId: id, documentId: what }), "Shared in the deal room."));
}
export async function releaseAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => releaseAnswer(ctx, str(fd, "questionId")), "Released to every lender."));
}
export async function allocateAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const allocations = [...fd.entries()].filter(([k]) => k.startsWith("alloc_")).map(([k, v]) => ({ commitmentId: k.slice(6), amountRupees: String(v || "0") }));
  return done(id, await runAction((ctx) => allocate(ctx, { dealId: id, allocations }), "Allocation saved."));
}
export async function termSheetAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => issueTermSheet(ctx, id), "Term sheet issued."));
}
export async function dropAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => dropLender(ctx, { dealLenderId: str(fd, "dealLenderId"), reason: str(fd, "reason") }), "Lender taken off the deal."));
}

export async function approveTermsAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => approveTermChanges(ctx, { dealId: id, note: str(fd, "note") }), "Changed terms signed off."));
}
