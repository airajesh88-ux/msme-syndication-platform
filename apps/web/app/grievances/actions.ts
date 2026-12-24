"use server";
import { revalidatePath } from "next/cache";
import { raiseGrievance } from "@msme/core";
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
