"use server";
import { revalidatePath } from "next/cache";
import { enterFigure, readBankStatements, runAllPulls, runCrossChecks, runPull, type PullKind } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const refresh = (id: string) => revalidatePath(`/staff/deals/${id}/data`);

export async function pullAllAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction(async (ctx) => {
    const out = await runAllPulls(ctx, id);
    return Object.values(out).filter((x) => (x as { status: string }).status === "succeeded").length;
  }, "Pulls finished. Any source that failed has a task for a person to get the data by hand.");
  if (r.ok) refresh(id);
  return r;
}

export async function pullOneAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction(async (ctx) => (await runPull(ctx, id, str(fd, "kind") as PullKind)).status, "Done.");
  if (r.ok) refresh(id);
  return r;
}

export async function readStatementAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction(async (ctx) => (await readBankStatements(ctx, id)).status, "Statement processed.");
  if (r.ok) refresh(id);
  return r;
}

export async function crossCheckAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction(async (ctx) => (await runCrossChecks(ctx, id)).filter((c) => c.status === "mismatch").length, "Cross-checks done. Any mismatch is now an exception in the controls hub.");
  if (r.ok) refresh(id);
  return r;
}

export async function enterFigureAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction(
    (ctx) => enterFigure(ctx, { dealId: id, field: str(fd, "field") as never, amountRupees: str(fd, "amountRupees") || undefined, months: str(fd, "months") || undefined, text: str(fd, "text") || undefined, asOf: str(fd, "asOf") || undefined, note: str(fd, "note") }),
    "Figure recorded with you as its source.",
  );
  if (r.ok) refresh(id);
  return r;
}
