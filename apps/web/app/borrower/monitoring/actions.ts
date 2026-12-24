"use server";
import { revalidatePath } from "next/cache";
import { SUBMISSION_FIELDS, submitPeriodFigures } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function submitFiguresAction(_: unknown, fd: FormData) {
  const figures = Object.fromEntries(SUBMISSION_FIELDS.map((k) => [k, str(fd, k)]));
  const r = await runAction(async (ctx) => {
    const out = await submitPeriodFigures(ctx, { dealId: str(fd, "dealId"), period: str(fd, "period"), figures, note: str(fd, "note") || undefined });
    return { breaches: out.tests.filter((t) => t.result === "breach").length };
  }, "Figures submitted. The lenders that funded your loan see the same submission.");
  if (r.ok) revalidatePath("/borrower/monitoring");
  return r;
}
