"use server";
import { revalidatePath } from "next/cache";
import { signMandateLetter } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function signMandateAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => signMandateLetter(ctx, { letterId: str(fd, "letterId"), fullName: str(fd, "fullName"), confirm: (fd.get("confirm") === "on") as true }), "Signed.");
  if (r.ok) {
    revalidatePath("/borrower/mandates");
    revalidatePath("/tasks");
  }
  return r;
}
