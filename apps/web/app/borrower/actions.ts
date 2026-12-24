"use server";
import { revalidatePath } from "next/cache";
import { giveConsent, inviteGuarantor, saveCompanyProfile, savePerson, uploadDocument, withdrawConsent } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function profileAction(_: unknown, fd: FormData) {
  const r = await runAction(
    (ctx) =>
      saveCompanyProfile(ctx, {
        legalName: str(fd, "legalName"),
        constitution: str(fd, "constitution") as never,
        pan: str(fd, "pan"),
        gstin: str(fd, "gstin"),
        cin: str(fd, "cin"),
        incorporatedOn: str(fd, "incorporatedOn"),
        registeredAddress: str(fd, "registeredAddress") || undefined,
      }),
    "Saved.",
  );
  if (r.ok) revalidatePath("/borrower/company");
  return r;
}

export async function personAction(_: unknown, fd: FormData) {
  const r = await runAction(
    (ctx) =>
      savePerson(ctx, {
        id: str(fd, "id") || undefined,
        fullName: str(fd, "fullName"),
        email: str(fd, "email"),
        pan: str(fd, "pan"),
        isPromoter: fd.get("isPromoter") === "on",
        isDirector: fd.get("isDirector") === "on",
        isGuarantor: fd.get("isGuarantor") === "on",
      }),
    "Saved.",
  );
  if (r.ok) revalidatePath("/borrower/company");
  return r;
}

export async function inviteGuarantorAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => inviteGuarantor(ctx, str(fd, "personId")), "Invitation sent. They can sign in to give their own consent.");
  if (r.ok) revalidatePath("/borrower/company");
  return r;
}

export async function giveConsentAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => giveConsent(ctx, { purpose: str(fd, "purpose") as never, confirm: (fd.get("confirm") === "on") as true }), "Consent recorded.");
  if (r.ok) revalidatePath("/borrower/consents");
  return r;
}

export async function withdrawConsentAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => withdrawConsent(ctx, str(fd, "consentId")), "Consent withdrawn.");
  if (r.ok) revalidatePath("/borrower/consents");
  return r;
}

export async function uploadAction(_: unknown, fd: FormData) {
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false as const, error: "Choose a file to upload" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = await runAction(
    (ctx) => uploadDocument(ctx, { dealId: str(fd, "dealId"), requirementKey: str(fd, "requirementKey") || undefined, title: str(fd, "title") || undefined, filename: file.name, contentType: file.type || "application/octet-stream", bytes }),
    "Uploaded. Our team will review it.",
  );
  if (r.ok) revalidatePath("/borrower/documents");
  return r;
}
