"use server";
import { redirect } from "next/navigation";
import { endViewAs, startViewAs } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function startViewAsAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => startViewAs(ctx, { targetUserId: str(fd, "targetUserId"), reason: str(fd, "reason") }));
  if (r.ok) redirect(`/staff/support/${(r.data as { id: string }).id}`);
  return r;
}

export async function endViewAsAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => endViewAs(ctx, str(fd, "grantId")));
  if (r.ok) redirect("/staff/support");
  return r;
}
