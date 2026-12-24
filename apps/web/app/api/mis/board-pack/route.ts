import { AuthzError } from "@msme/authz";
import { boardPack } from "@msme/core";
import { requireSession } from "@/lib/session";

/** The dated board pack as Markdown; MIS readers only, and every download is audited. */
export async function GET() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform") return new Response("Not found", { status: 404 });
  try {
    const p = await boardPack(s.ctx);
    return new Response(p.markdown, { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="board-pack-${p.asOf.toISOString().slice(0, 10)}.md"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AuthzError) return new Response("Forbidden", { status: 403 });
    throw e;
  }
}
