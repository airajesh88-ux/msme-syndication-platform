"use server";
import { revalidatePath } from "next/cache";
import { addCovenant, addStandardCovenants, closeAlert, prepareLenderReport, releaseLenderReport, requestWaiver, setWatchlist } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const done = <T,>(id: string, r: T & { ok: boolean }) => {
  if (r.ok) revalidatePath(`/staff/deals/${id}/monitoring`);
  return r;
};
export async function standardCovenantsAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => addStandardCovenants(ctx, id), "Standard covenants added."));
}
export async function addCovenantAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => addCovenant(ctx, { dealId: id, metric: str(fd, "metric") as "dscr", operator: str(fd, "operator") as "min", threshold: str(fd, "threshold") }), "Covenant added."));
}
export async function closeAlertAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => closeAlert(ctx, { alertId: str(fd, "alertId"), note: str(fd, "note") }), "Alert closed."));
}
export async function watchlistAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => setWatchlist(ctx, { dealId: id, on: str(fd, "on") === "1", note: str(fd, "note") }), "Watchlist updated."));
}
export async function prepareReportAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => prepareLenderReport(ctx, { dealId: id, period: str(fd, "period"), commentary: str(fd, "commentary") }), "Report prepared. Someone else must release it."));
}
export async function releaseReportAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => releaseLenderReport(ctx, str(fd, "reportId")), "Report released to the funding lenders."));
}

export async function waiverAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => requestWaiver(ctx, { alertId: str(fd, "alertId"), reason: str(fd, "reason") }), "Waiver request sent to the funding lenders."));
}
