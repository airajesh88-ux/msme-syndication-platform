import { AuthzError } from "@msme/authz";
import { DomainError, inspectionPack } from "@msme/core";
import { requireSession } from "@/lib/session";

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

/** A dated, read-only inspection extract as JSON; audit readers (auditor, inspector, compliance) only, and audited. */
export async function GET(req: Request) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform") return new Response("Not found", { status: 404 });
  const u = new URL(req.url);
  const from = u.searchParams.get("from") ?? "";
  const to = u.searchParams.get("to") ?? "";
  try {
    const p = await inspectionPack(s.ctx, { from, to });
    return new Response(json(p), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="inspection-pack-${from}-to-${to}.json"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AuthzError && e.code === "STEP_UP_REQUIRED") return Response.redirect(new URL(`/step-up?next=${encodeURIComponent("/admin/audit")}`, req.url), 303);
    if (e instanceof AuthzError) return new Response("Forbidden", { status: 403 });
    if (e instanceof DomainError) return new Response(e.message, { status: 400 });
    throw e;
  }
}
