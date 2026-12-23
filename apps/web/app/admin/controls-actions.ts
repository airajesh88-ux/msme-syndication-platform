"use server";
import { revalidatePath } from "next/cache";
import { clearException, recordControlTest, takeException } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function controlTestAction(_: unknown, fd: FormData) {
  const r = await runAction(
    (ctx) => recordControlTest(ctx, { controlCode: str(fd, "controlCode"), result: str(fd, "result") as "pass" | "fail", notes: str(fd, "notes"), evidenceRef: str(fd, "evidenceRef") || undefined }),
    "Test recorded.",
  );
  if (r.ok) {
    revalidatePath("/admin/controls");
    revalidatePath("/admin/exceptions");
  }
  return r;
}

export async function takeExceptionAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => takeException(ctx, str(fd, "id")), "Assigned to you.");
  if (r.ok) revalidatePath("/admin/exceptions");
  return r;
}

export async function clearExceptionAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => clearException(ctx, { id: str(fd, "id"), note: str(fd, "note") }), "Cleared.");
  if (r.ok) revalidatePath("/admin/exceptions");
  return r;
}
