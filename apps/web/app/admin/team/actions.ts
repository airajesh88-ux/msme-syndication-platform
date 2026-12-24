"use server";
import { revalidatePath } from "next/cache";
import { handOverTasks, reassignTask } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function reassignTaskAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => reassignTask(ctx, { taskId: str(fd, "taskId"), toUserId: str(fd, "toUserId"), reason: str(fd, "reason") }), "Task reassigned.");
  if (r.ok) revalidatePath("/admin/team");
  return r;
}

export async function handOverAction(_: unknown, fd: FormData) {
  const r = await runAction(async (ctx) => {
    const out = await handOverTasks(ctx, { fromUserId: str(fd, "fromUserId"), toUserId: str(fd, "toUserId"), reason: str(fd, "reason") });
    return out;
  }, "Tasks handed over.");
  if (r.ok) revalidatePath("/admin/team");
  return r;
}
