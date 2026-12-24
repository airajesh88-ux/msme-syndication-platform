"use server";
import { revalidatePath } from "next/cache";
import { decideWaiver } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function decideWaiverAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => decideWaiver(ctx, { waiverId: str(fd, "waiverId"), decision: str(fd, "decision") as "consent", note: str(fd, "note") || undefined }), "Answer recorded.");
  if (r.ok) revalidatePath("/lender/portfolio");
  return r;
}
