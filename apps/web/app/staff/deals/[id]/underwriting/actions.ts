"use server";
import { revalidatePath } from "next/cache";
import { addCollateral, assignAgency, clearFraudFlag, decideAgencyReport, importSpread, LINE_KEYS, recordFieldVisit, runFraudChecks, setBorrowerGroup, runGapAnalysis, runScorecards, saveMappings, savePillar, saveStatement, setDealTerms, VISIT_CHECKLIST } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const refresh = (id: string) => revalidatePath(`/staff/deals/${id}/underwriting`);
const done = <T,>(id: string, r: T & { ok: boolean }) => {
  if (r.ok) refresh(id);
  return r;
};

export async function termsAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => setDealTerms(ctx, { dealId: id, tenorMonths: str(fd, "tenorMonths"), sector: str(fd, "sector") }), "Saved."));
}

export async function importAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction(async (ctx) => {
    const out = await importSpread(ctx, { dealId: id, csv: str(fd, "csv") });
    return out;
  });
  if (r.ok && r.data?.status === "needs_mapping") return { ok: false as const, error: `Map these lines first, then import again: ${r.data.unmapped.join("; ")}`, code: "NEEDS_MAPPING" };
  return done(id, r.ok ? { ...r, message: `Imported ${r.data!.status === "saved" ? r.data!.years.join(", ") : ""}.` } : r);
}

export async function mappingAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const mappings = str(fd, "mappings").split("\n").map((l) => l.split("=").map((x) => x.trim())).filter((p) => p.length === 2 && p[0] && p[1]).map(([label, key]) => ({ label: label!, key: key! }));
  return done(id, await runAction((ctx) => saveMappings(ctx, { dealId: id, mappings }), `Saved ${mappings.length} mapping(s). Import the file again.`));
}

export async function statementAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const linesRupees = Object.fromEntries(LINE_KEYS.map((k) => [k, str(fd, k)]).filter(([, v]) => v !== ""));
  return done(id, await runAction((ctx) => saveStatement(ctx, { dealId: id, fiscalYear: str(fd, "fiscalYear"), linesRupees }), "Year saved."));
}

export async function pillarAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const answers: Record<string, { answer: "yes" | "no" | "na"; note?: string }> = {};
  for (const [k, v] of fd.entries()) if (k.startsWith("q_")) answers[k.slice(2)] = { answer: String(v) as "yes" | "no" | "na", note: str(fd, `n_${k.slice(2)}`) || undefined };
  return done(id, await runAction((ctx) => savePillar(ctx, { dealId: id, pillarKey: str(fd, "pillarKey"), answers, rating: str(fd, "rating"), note: str(fd, "note") || undefined }), "Pillar saved."));
}

export async function collateralAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => addCollateral(ctx, { dealId: id, securityType: str(fd, "securityType"), description: str(fd, "description"), ownerName: str(fd, "ownerName"), location: str(fd, "location") || undefined, marketValueRupees: str(fd, "marketValueRupees"), valuedOn: str(fd, "valuedOn") || undefined, encumbrance: str(fd, "encumbrance") || undefined, insurer: str(fd, "insurer") || undefined, sumInsuredRupees: str(fd, "sumInsuredRupees") || undefined, insuranceExpiry: str(fd, "insuranceExpiry") || undefined }), "Collateral added."));
}

export async function assignAgencyAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => assignAgency(ctx, { dealId: id, agencyOrgId: str(fd, "agencyOrgId"), kind: str(fd, "kind") as never, collateralId: str(fd, "collateralId") || undefined, instructions: str(fd, "instructions"), dueDays: str(fd, "dueDays") || undefined }), "Sent to the agency."));
}

export async function decideAgencyAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => decideAgencyReport(ctx, { assignmentId: str(fd, "assignmentId"), decision: str(fd, "decision") as "accept" | "return", note: str(fd, "note") || undefined }), "Done."));
}

export async function visitAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const photos: { filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer>; latitude: number | null; longitude: number | null; takenAt: Date }[] = [];
  for (const f of fd.getAll("photos")) {
    if (!(f instanceof File) || f.size === 0) continue;
    photos.push({ filename: f.name, contentType: f.type || "image/jpeg", bytes: new Uint8Array(await f.arrayBuffer()), latitude: Number(str(fd, "latitude")) || null, longitude: Number(str(fd, "longitude")) || null, takenAt: f.lastModified ? new Date(f.lastModified) : new Date() });
  }
  const checklist = Object.fromEntries(Object.keys(VISIT_CHECKLIST).map((k) => [k, (str(fd, `v_${k}`) || "na") as "yes" | "no" | "na"]));
  return done(id, await runAction((ctx) => recordFieldVisit(ctx, { dealId: id, visitedOn: str(fd, "visitedOn"), observations: str(fd, "observations"), checklist, latitude: str(fd, "latitude") ? Number(str(fd, "latitude")) : null, longitude: str(fd, "longitude") ? Number(str(fd, "longitude")) : null, photos }), "Visit recorded."));
}

export async function fraudAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction(async (ctx) => (await runFraudChecks(ctx, id)).newFlags, "Red-flag checks done."));
}

export async function clearFlagAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => clearFraudFlag(ctx, { flagId: str(fd, "flagId"), note: str(fd, "note") }), "Cleared."));
}

export async function scoreAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction(async (ctx) => (await runScorecards(ctx, id)).length, "Scored."));
}

export async function gapAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction(async (ctx) => (await runGapAnalysis(ctx, id)).tasksMade, "Gap analysis done. Any gap that can be closed is now a task."));
}

export async function groupAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  return done(id, await runAction((ctx) => setBorrowerGroup(ctx, { orgId: str(fd, "orgId"), groupName: str(fd, "groupName") }), "Saved."));
}
