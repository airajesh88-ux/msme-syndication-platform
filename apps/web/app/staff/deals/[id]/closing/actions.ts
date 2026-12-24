"use server";
import { revalidatePath } from "next/cache";
import { addClosingCondition, closeClosingCondition } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const done = <T,>(id: string, r: T & { ok: boolean }) => {
  if (r.ok) revalidatePath(`/staff/deals/${id}/closing`);
  return r;
};
export async function addConditionAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => addClosingCondition(ctx, { dealId: id, title: str(fd, "title"), ownerParty: str(fd, "ownerParty") as "borrower" | "arranger" | "lender", dueOn: str(fd, "dueOn") || undefined, lenderOrgId: str(fd, "lenderOrgId") || undefined }), "Condition added."));
}
export async function closeConditionAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => closeClosingCondition(ctx, { conditionId: str(fd, "conditionId"), status: str(fd, "status") as "met" | "waived", note: str(fd, "note") || undefined }), "Saved."));
}
