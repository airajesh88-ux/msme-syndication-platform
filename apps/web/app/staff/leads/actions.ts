"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addActivity, convertLead, createLead, rejectLead, saveQualification, takeLead, type LostReason } from "@msme/core";
import { runAction, str, type ActionResult } from "@/lib/actions";

const leadInput = (fd: FormData) => ({
  companyName: str(fd, "companyName"),
  contactName: str(fd, "contactName"),
  contactEmail: str(fd, "contactEmail"),
  contactPhone: str(fd, "contactPhone"),
  city: str(fd, "city") || undefined,
  sector: str(fd, "sector"),
  turnoverBand: str(fd, "turnoverBand") as never,
  requestedAmountRupees: str(fd, "requestedAmountRupees"),
  purpose: str(fd, "purpose") || undefined,
});

export async function createLeadAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const r = await runAction((ctx) => createLead(ctx, leadInput(fd)));
  if (r.ok) {
    revalidatePath("/staff/leads");
    redirect(`/staff/leads/${(r.data as { id: string }).id}`);
  }
  return r;
}

const refresh = (id: string) => (r: ActionResult) => {
  if (r.ok) {
    revalidatePath(`/staff/leads/${id}`);
    revalidatePath("/staff/leads");
  }
  return r;
};

export async function takeLeadAction(_: unknown, fd: FormData) {
  const id = str(fd, "leadId");
  return refresh(id)(await runAction((ctx) => takeLead(ctx, id), "The lead is yours."));
}

export async function activityAction(_: unknown, fd: FormData) {
  const id = str(fd, "leadId");
  return refresh(id)(await runAction((ctx) => addActivity(ctx, { leadId: id, kind: str(fd, "kind") as never, summary: str(fd, "summary"), isPrivate: fd.get("isPrivate") === "on", nextActionOn: str(fd, "nextActionOn") || undefined }), str(fd, "nextActionOn") ? "Logged, with a follow-up task." : "Logged."));
}

export async function qualifyAction(_: unknown, fd: FormData) {
  const id = str(fd, "leadId");
  const answers: Record<string, boolean> = {};
  for (const [k, v] of fd.entries()) if (k.startsWith("q_")) answers[k.slice(2)] = v === "yes";
  const r = await runAction((ctx) => saveQualification(ctx, { leadId: id, answers, note: str(fd, "note") || undefined }));
  if (r.ok) {
    const d = r.data as { passed: boolean; failures: string[] };
    r.message = d.passed ? "The lead meets the credit policy." : `Not yet: ${d.failures.join("; ")}`;
  }
  return refresh(id)(r);
}

export async function convertAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "leadId");
  const borrower = str(fd, "borrowerOrgId");
  const r = await runAction((ctx) =>
    convertLead(ctx, {
      leadId: id,
      borrowerOrgId: borrower && borrower !== "new" ? borrower : undefined,
      newBorrowerName: borrower === "new" ? str(fd, "newBorrowerName") : undefined,
      dealName: str(fd, "dealName"),
      loanType: str(fd, "loanType") as never,
    }),
  );
  if (r.ok) {
    revalidatePath("/staff/leads");
    revalidatePath("/staff/deals");
    redirect(`/staff/deals/${(r.data as { id: string }).id}`);
  }
  return r;
}

export async function rejectLeadAction(_: unknown, fd: FormData) {
  const id = str(fd, "leadId");
  return refresh(id)(await runAction((ctx) => rejectLead(ctx, { leadId: id, reason: str(fd, "reason"), category: (str(fd, "category") || "other") as LostReason }), "Lead closed."));
}
