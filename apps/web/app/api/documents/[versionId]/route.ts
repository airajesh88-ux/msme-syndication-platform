import { NextResponse } from "next/server";
import { AuthzError } from "@msme/authz";
import { DomainError, readDocumentVersion } from "@msme/core";
import { getSessionState } from "@/lib/session";

/** Downloads a scanned, clean file for someone allowed to see it. Every read is logged. */
export async function GET(_req: Request, { params }: { params: Promise<{ versionId: string }> }) {
  const s = await getSessionState();
  if (s.kind !== "ok") return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  const { versionId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(versionId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const f = await readDocumentVersion(s.ctx, versionId);
    const safeName = f.filename.replace(/[^\w.\- ]/g, "_");
    return new NextResponse(Buffer.from(f.bytes), {
      headers: {
        "content-type": f.contentType,
        "content-disposition": `attachment; filename="${safeName}"`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof DomainError) return NextResponse.json({ error: e.message }, { status: e.code === "NOT_SCANNED" ? 423 : 404 });
    if (e instanceof AuthzError) return NextResponse.json({ error: e.message }, { status: 403 });
    throw e;
  }
}
