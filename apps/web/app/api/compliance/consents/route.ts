import { AuthzError } from "@msme/authz";
import { consentRegisterCsv } from "@msme/core";
import { requireSession } from "@/lib/session";

/** The consent register as CSV; staff with consent.view only, and every export is audited. */
export async function GET(req: Request) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform") return new Response("Not found", { status: 404 });
  try {
    const csv = await consentRegisterCsv(s.ctx);
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="consent-register-${new Date().toISOString().slice(0, 10)}.csv"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AuthzError && e.code === "STEP_UP_REQUIRED") return Response.redirect(new URL(`/step-up?next=${encodeURIComponent("/staff/compliance")}`, req.url), 303);
    if (e instanceof AuthzError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
}
