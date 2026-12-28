"use server";
import { revalidatePath } from "next/cache";
import { addBankAccount, addPayee, approvePayout, confirmBankAccountCallback, createReferralPayout, exportPayoutBatch, recordReceipt, rejectPayout, resolveReconBreak, runReconciliationNow } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const done = <T,>(r: T & { ok: boolean }) => {
  if (r.ok) revalidatePath("/staff/finance");
  return r;
};
export async function receiptAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => recordReceipt(ctx, { invoiceId: str(fd, "invoiceId"), amountRupees: str(fd, "amountRupees"), receivedOn: str(fd, "receivedOn"), reference: str(fd, "reference") }), "Receipt recorded."));
}
export async function payeeAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => addPayee(ctx, { orgId: str(fd, "orgId") || undefined, name: str(fd, "name") }), "Payee added."));
}
export async function accountAction(_: unknown, fd: FormData) {
  const r = await runAction((ctx) => addBankAccount(ctx, { payeeId: str(fd, "payeeId"), holderName: str(fd, "holderName"), accountNumber: str(fd, "accountNumber"), ifsc: str(fd, "ifsc") }));
  if (!r.ok) return r;
  revalidatePath("/staff/finance");
  const d = r.data!;
  return d.status === "penny_verified"
    ? { ok: true as const, message: `Penny drop matched (${d.nameMatchPct}%). A different colleague must now record the call-back.` }
    : { ok: false as const, error: d.status === "name_mismatch" ? `The bank returned "${d.nameAtBank}", which does not match (${d.nameMatchPct}%). The account cannot be used.` : "The penny drop could not reach the account.", code: d.status };
}
export async function callbackAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => confirmBankAccountCallback(ctx, { bankAccountId: str(fd, "bankAccountId"), note: str(fd, "note") }), "Call-back recorded; the account is active."));
}
export async function payoutAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => createReferralPayout(ctx, { dealId: str(fd, "dealId") }), "Payout created; it waits for a checker."));
}
export async function approveAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => approvePayout(ctx, { payoutId: str(fd, "payoutId"), note: str(fd, "note") || undefined }), "Approval recorded."));
}
export async function rejectAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => rejectPayout(ctx, { payoutId: str(fd, "payoutId"), reason: str(fd, "reason") }), "Rejected."));
}
export async function exportAction() {
  return done(await runAction((ctx) => exportPayoutBatch(ctx), "Batch file ready in the list below."));
}
export async function reconcileAction() {
  // Checked and audited in core (recon.run), not only by hiding the button.
  return done(await runAction((ctx) => runReconciliationNow(ctx), "Reconciliation run."));
}
export async function resolveAction(_: unknown, fd: FormData) {
  return done(await runAction((ctx) => resolveReconBreak(ctx, { breakId: str(fd, "breakId"), note: str(fd, "note") }), "Marked resolved."));
}
