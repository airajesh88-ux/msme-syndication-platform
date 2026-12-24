"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addDealTask, changeDealOwner, createDeal, reviewDocument, runBureauPull, runCompanyKyc, runGstPull, runPersonKyc, sendMandateLetter, transitionDeal } from "@msme/core";
import { runAction, str, type ActionResult } from "@/lib/actions";

export async function createDealAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const r = await runAction((ctx) =>
    createDeal(ctx, { name: str(fd, "name"), borrowerOrgId: str(fd, "borrowerOrgId"), amountRupees: str(fd, "amountRupees"), loanType: str(fd, "loanType") as never }),
  );
  if (r.ok) {
    revalidatePath("/staff/deals");
    redirect(`/staff/deals/${(r.data as { id: string }).id}`);
  }
  return r;
}

export async function transitionAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const dealId = str(fd, "dealId");
  const r = await runAction(
    (ctx) =>
      transitionDeal(ctx, {
        dealId,
        to: str(fd, "to"),
        reason: str(fd, "reason") || undefined,
        overrideReason: str(fd, "overrideReason") || undefined,
        acknowledgeDeviations: fd.get("acknowledgeDeviations") === "on",
        revisitOn: str(fd, "revisitOn") || undefined,
        declineCategory: str(fd, "declineCategory") || undefined,
      }),
    "Moved.",
  );
  if (r.ok) {
    revalidatePath(`/staff/deals/${dealId}`);
    revalidatePath(`/staff/deals/${dealId}/memo`);
    revalidatePath("/staff/deals");
    revalidatePath("/tasks");
  }
  return r;
}

export async function addTaskAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const dealId = str(fd, "dealId");
  const [orgId, role] = str(fd, "target").split("|");
  const r = await runAction(
    (ctx) =>
      addDealTask(ctx, {
        dealId,
        orgId: orgId ?? "",
        role: role ?? "",
        title: str(fd, "title"),
        description: str(fd, "description") || undefined,
        dueHours: str(fd, "dueHours"),
        required: fd.get("required") === "on",
      }),
    "Task added.",
  );
  if (r.ok) revalidatePath(`/staff/deals/${dealId}`);
  return r;
}

export async function sendMandateAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const dealId = str(fd, "dealId");
  const r = await runAction((ctx) => sendMandateLetter(ctx, dealId), "Mandate letter sent to the borrower.");
  if (r.ok) revalidatePath(`/staff/deals/${dealId}`);
  return r;
}

export async function reviewDocAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const dealId = str(fd, "dealId");
  const decision = str(fd, "decision") as "accepted" | "rejected";
  const r = await runAction((ctx) => reviewDocument(ctx, { documentId: str(fd, "documentId"), decision, note: str(fd, "note") || undefined }), decision === "accepted" ? "Accepted." : "Sent back to the borrower.");
  if (r.ok) revalidatePath(`/staff/deals/${dealId}`);
  return r;
}

export async function pullAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const dealId = str(fd, "dealId");
  const kind = str(fd, "kind");
  const target = str(fd, "target");
  const r = await runAction(async (ctx) => {
    const res =
      kind === "kyc_company" ? await runCompanyKyc(ctx, target, dealId)
      : kind === "kyc_person" ? await runPersonKyc(ctx, target, dealId)
      : kind === "gst" ? await runGstPull(ctx, target, dealId)
      : await runBureauPull(ctx, target, dealId);
    return res;
  });
  if (r.ok) {
    const d = r.data as { status?: string; reason?: string; score?: number; turnoverPaise?: string };
    r.message = d.status ? `Result: ${d.status.replace("_", " ")}${d.reason ? ` (${d.reason})` : ""}` : d.score ? `Bureau score ${d.score}` : d.turnoverPaise ? `GST turnover ₹${(BigInt(d.turnoverPaise) / 100n).toLocaleString("en-IN")} over 12 months` : "Done.";
    revalidatePath(`/staff/deals/${dealId}`);
  }
  return r;
}

export async function changeOwnerAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const dealId = str(fd, "dealId");
  const r = await runAction((ctx) => changeDealOwner(ctx, { dealId, toUserId: str(fd, "toUserId"), reason: str(fd, "reason") }), "Relationship manager changed.");
  if (r.ok) revalidatePath(`/staff/deals/${dealId}`);
  return r;
}
