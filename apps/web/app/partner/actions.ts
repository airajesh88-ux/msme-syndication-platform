"use server";
import { revalidatePath } from "next/cache";
import { acceptPartnerAgreement, referLead } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function acceptAgreementAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => acceptPartnerAgreement(ctx, { agreementId: str(fd, "agreementId"), fullName: str(fd, "fullName"), confirm: (fd.get("confirm") === "on") as true }), "Agreement accepted. You can refer businesses now.");
  if (r.ok) revalidatePath("/partner");
  return r;
}

export async function referAction(_: unknown, fd: FormData) {
  const r = await runAction(
    (ctx) =>
      referLead(ctx, {
        companyName: str(fd, "companyName"),
        contactName: str(fd, "contactName"),
        contactEmail: str(fd, "contactEmail"),
        contactPhone: str(fd, "contactPhone"),
        city: str(fd, "city") || undefined,
        sector: str(fd, "sector"),
        turnoverBand: str(fd, "turnoverBand") as never,
        requestedAmountRupees: str(fd, "requestedAmountRupees"),
        purpose: str(fd, "purpose") || undefined,
        consent: fd.get("consent") === "on",
      }),
    "Thank you. The referral is with our team.",
  );
  if (r.ok) revalidatePath("/partner");
  return r;
}
