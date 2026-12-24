import { AuthzError } from "@msme/authz";
import { DomainError, readAttachment } from "@msme/core";
import { requireSession } from "@/lib/session";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  try {
    const f = await readAttachment(s.ctx, id);
    return new Response(Buffer.from(f.bytes), { headers: { "content-type": f.contentType, "content-disposition": `attachment; filename="${f.filename.replace(/[^\w.\-]/g, "_")}"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AuthzError) return new Response("Forbidden", { status: 403 });
    if (e instanceof DomainError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
