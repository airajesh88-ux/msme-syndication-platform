import { NextResponse } from "next/server";
import { AuthzError } from "@msme/authz";
import { exportAudit } from "@msme/core";
import { getSessionState } from "@/lib/session";

export async function GET(req: Request) {
  const s = await getSessionState();
  if (s.kind !== "ok") return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const params = Object.fromEntries(new URL(req.url).searchParams.entries());
  try {
    const csv = await exportAudit(s.ctx, params);
    return new NextResponse(csv, {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" },
    });
  } catch (e) {
    if (e instanceof AuthzError && e.code === "STEP_UP_REQUIRED") return NextResponse.redirect(new URL(`/step-up?next=${encodeURIComponent("/admin/audit")}`, req.url));
    if (e instanceof AuthzError) return NextResponse.json({ error: e.message }, { status: 403 });
    throw e;
  }
}
