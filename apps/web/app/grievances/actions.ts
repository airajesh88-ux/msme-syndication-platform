"use server";
import { revalidatePath } from "next/cache";
import { raiseDataRequest, raiseGrievance } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function raiseGrievanceAction(_: unknown, fd: FormData) {
  const r = await runAction(async (ctx) => {
    const g = await raiseGrievance(ctx, { category: str(fd, "category") as "service", description: str(fd, "description") });
    return { ref: g.ref };
  });
  if (r.ok) {
    revalidatePath("/grievances");
    return { ...r, message: `Complaint ${(r.data as { ref: string }).ref} raised. Our compliance team will reply.` };
  }
  return r;
}

export async function raiseDataRequestAction(_: unknown, fd: FormData) {
  const r = await runAction(async (ctx) => {
    const d = await raiseDataRequest(ctx, { kind: str(fd, "kind") as "access", details: str(fd, "details") });
    return { ref: d.ref };
  });
  if (r.ok) {
    revalidatePath("/grievances");
    return { ...r, message: `Request ${(r.data as { ref: string }).ref} sent. Our compliance team will reply by email.` };
  }
  return r;
}
