"use server";
import { revalidatePath } from "next/cache";
import { submitAgencyReport } from "@msme/core";
import { runAction, str } from "@/lib/actions";

export async function submitReportAction(_: unknown, fd: FormData) {
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false as const, error: "Attach your report" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const title = str(fd, "titleClear");
  const r = await runAction(
    (ctx) => submitAgencyReport(ctx, { assignmentId: str(fd, "assignmentId"), report: { filename: file.name, contentType: file.type || "application/pdf", bytes }, valuationRupees: str(fd, "valuationRupees") || undefined, titleClear: title === "" ? undefined : title === "yes", remarks: str(fd, "remarks") }),
    "Report submitted. The arranger will review it.",
  );
  if (r.ok) revalidatePath("/agency");
  return r;
}
