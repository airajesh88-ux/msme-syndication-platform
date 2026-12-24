"use server";
import { revalidatePath } from "next/cache";
import { addSignatory, cancelChangeRequest, proposeProfile, removeSignatory, saveLenderEntity, signLenderAgreement } from "@msme/core";
import { runAction, str } from "@/lib/actions";
import { formToProfile } from "./profile-form";

const refresh = () => {
  revalidatePath("/lender");
  revalidatePath("/lender/onboarding");
  revalidatePath("/lender/profile");
};

export async function entityAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => saveLenderEntity(ctx, { legalName: str(fd, "legalName"), regulatorRef: str(fd, "regulatorRef"), pan: str(fd, "pan"), registeredAddress: str(fd, "registeredAddress") }), "Saved. The arranger will run the entity check.");
  if (r.ok) refresh();
  return r;
}

export async function addSignatoryAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => addSignatory(ctx, { fullName: str(fd, "fullName"), designation: str(fd, "designation"), email: str(fd, "email"), pan: str(fd, "pan"), authorityRef: str(fd, "authorityRef") }), "Signatory added. The arranger will run their identity check.");
  if (r.ok) refresh();
  return r;
}

export async function removeSignatoryAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => removeSignatory(ctx, str(fd, "signatoryId")), "Removed.");
  if (r.ok) refresh();
  return r;
}

export async function signAgreementAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => signLenderAgreement(ctx, { agreementId: str(fd, "agreementId"), fullName: str(fd, "fullName"), confirm: (fd.get("confirm") === "on") as true }), "Signed. Your organisation can now be shown deals.");
  if (r.ok) refresh();
  return r;
}

export async function proposeProfileAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => proposeProfile(ctx, { profile: formToProfile(fd), changeNote: str(fd, "changeNote") }), "Sent for approval. The current version applies until the arranger approves the change.");
  if (r.ok) refresh();
  return r;
}

export async function withdrawProfileAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => cancelChangeRequest(ctx, str(fd, "changeRequestId")), "Withdrawn.");
  if (r.ok) refresh();
  return r;
}
