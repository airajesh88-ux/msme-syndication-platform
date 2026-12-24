"use server";
import { revalidatePath } from "next/cache";
import { openCommittee, saveMemo, voteInCommittee } from "@msme/core";
import { runAction, str } from "@/lib/actions";

const refresh = (id: string) => {
  revalidatePath(`/staff/deals/${id}/memo`);
  revalidatePath(`/staff/deals/${id}`);
};

export async function saveMemoAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const keys = str(fd, "keys").split(",").filter(Boolean);
  const sections = keys.map((k) => ({ key: k, title: str(fd, `title_${k}`), text: str(fd, `text_${k}`) }));
  const r = await runAction((ctx) => saveMemo(ctx, { dealId: id, sections }));
  if (!r.ok) return r;
  refresh(id);
  const v = r.data!;
  return v.verification.ok
    ? { ok: true as const, message: `Version ${v.memo.versionNo} saved and verified.${v.closedTask ? " The drafting task is done." : ""}` }
    : { ok: false as const, error: `Version ${v.memo.versionNo} saved but not verified: ${v.verification.problems.join("; ")}`, code: "NOT_VERIFIED" };
}

export async function openCommitteeAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction((ctx) => openCommittee(ctx, id), "Committee meeting opened.");
  if (r.ok) refresh(id);
  return r;
}

export async function voteAction(_: unknown, fd: FormData) {
  const id = str(fd, "dealId");
  const r = await runAction((ctx) =>
    voteInCommittee(ctx, { meetingId: str(fd, "meetingId"), vote: str(fd, "vote") as "approve" | "decline" | "abstain", note: str(fd, "note") || undefined, acknowledgeDeviations: fd.get("acknowledgeDeviations") === "on" }),
  );
  if (!r.ok) return r;
  refresh(id);
  const v = r.data!;
  return { ok: true as const, message: v.decided ? `Vote recorded. The committee has decided: ${v.outcome === "approve" ? "approved" : "declined"}.` : `Vote recorded (${v.votes} so far).` };
}
