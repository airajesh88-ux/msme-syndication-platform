"use server";
import { revalidatePath } from "next/cache";
import { claimTask, completeTask, releaseTask } from "@msme/core";
import { runAction, str, type ActionResult } from "@/lib/actions";

const after = (r: ActionResult) => {
  if (r.ok) revalidatePath("/tasks");
  return r;
};

export async function claimAction(_: unknown, fd: FormData) {
  return after(await runAction((ctx) => claimTask(ctx, str(fd, "taskId")), "It's yours now."));
}
export async function releaseAction(_: unknown, fd: FormData) {
  return after(await runAction((ctx) => releaseTask(ctx, str(fd, "taskId")), "Handed back."));
}
export async function completeAction(_: unknown, fd: FormData) {
  return after(await runAction((ctx) => completeTask(ctx, { taskId: str(fd, "taskId"), note: str(fd, "note") }), "Done."));
}
