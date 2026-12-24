"use server";
import { revalidatePath } from "next/cache";
import { approveChangeRequest, issueLenderAgreement, onboardLender, rejectChangeRequest, runLenderKyb, runSignatoryKyc, setLenderStatus } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const refresh = (id?: string) => {
  revalidatePath("/staff/lenders");
  if (id) revalidatePath(`/staff/lenders/${id}`);
};

export async function onboardLenderAction(_: unknown, fd: FormData) {
  const orgId = str(fd, "orgId");
  const r = await runAction(
    (ctx) => onboardLender(ctx, { orgId: orgId && orgId !== "new" ? orgId : undefined, newOrgName: orgId === "new" ? str(fd, "newOrgName") : undefined, lenderType: str(fd, "lenderType") as never, feeBps: str(fd, "feeBps") || undefined }),
    "Lender added. Its admin can now enter its details and signatories in the lender portal.",
  );
  if (r.ok) refresh();
  return r;
}

export async function lenderKybAction(_: unknown, fd: FormData) {
  const id = str(fd, "lenderId");
  const r = await runAction(async (ctx) => (await runLenderKyb(ctx, id)).status, "Entity check done.");
  if (r.ok) refresh(id);
  return r;
}

export async function signatoryKycAction(_: unknown, fd: FormData) {
  const id = str(fd, "lenderId");
  const r = await runAction(async (ctx) => (await runSignatoryKyc(ctx, str(fd, "signatoryId"))).status, "Identity check done.");
  if (r.ok) refresh(id);
  return r;
}

export async function issueAgreementAction(_: unknown, fd: FormData) {
  const id = str(fd, "lenderId");
  const r = await runAction((ctx) => issueLenderAgreement(ctx, id), "Agreement sent to the lender for signature.");
  if (r.ok) refresh(id);
  return r;
}

export async function lenderStatusAction(_: unknown, fd: FormData) {
  const id = str(fd, "lenderId");
  const r = await runAction((ctx) => setLenderStatus(ctx, id, str(fd, "status") as "active" | "suspended", str(fd, "reason")), "Saved.");
  if (r.ok) refresh(id);
  return r;
}

export async function decideProfileAction(_: unknown, fd: FormData) {
  const id = str(fd, "lenderId");
  const approve = str(fd, "decision") === "approve";
  const r = await runAction(
    (ctx) => (approve ? approveChangeRequest(ctx, str(fd, "changeRequestId"), str(fd, "comment") || "Approved") : rejectChangeRequest(ctx, str(fd, "changeRequestId"), str(fd, "comment"))),
    approve ? "Approved. The new version applies now." : "Sent back to the lender.",
  );
  if (r.ok) refresh(id);
  return r;
}
