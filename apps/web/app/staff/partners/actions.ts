"use server";
import { revalidatePath } from "next/cache";
import { onboardPartner, setPartnerStatus } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function onboardPartnerAction(_: unknown, fd: FormData) {
  const orgId = str(fd, "orgId");
  const r = await runAction(
    (ctx) => onboardPartner(ctx, { orgId: orgId && orgId !== "new" ? orgId : undefined, newOrgName: orgId === "new" ? str(fd, "newOrgName") : undefined, feeBps: str(fd, "feeBps") || undefined }),
    "Partner added. Their agreement is waiting for them in the partner portal.",
  );
  if (r.ok) revalidatePath("/staff/partners");
  return r;
}

export async function partnerStatusAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => setPartnerStatus(ctx, str(fd, "partnerId"), str(fd, "status") as "active" | "suspended", str(fd, "reason")), "Saved.");
  if (r.ok) revalidatePath("/staff/partners");
  return r;
}
