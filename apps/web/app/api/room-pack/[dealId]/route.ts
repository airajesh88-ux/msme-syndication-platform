import { AuthzError } from "@msme/authz";
import { DomainError, exportDealPack } from "@msme/core";
import { requireSession } from "@/lib/session";

/** The deal pack as JSON for a lender's own systems; same access as the room, and every export is logged. */
export async function GET(req: Request, { params }: { params: Promise<{ dealId: string }> }) {
  const s = await requireSession();
  const { dealId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(dealId) || s.principal.activeOrgType !== "lender") return new Response("Not found", { status: 404 });
  try {
    const p = await exportDealPack(s.ctx, dealId);
    return new Response(JSON.stringify(p, null, 2), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${p.deal.code}-deal-pack.json"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AuthzError && e.code === "STEP_UP_REQUIRED") return Response.redirect(new URL(`/step-up?next=${encodeURIComponent(`/lender/deals/${dealId}`)}`, req.url), 303);
    if (e instanceof AuthzError) return new Response("Forbidden", { status: 403 });
    if (e instanceof DomainError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
