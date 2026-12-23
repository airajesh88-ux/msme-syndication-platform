import { notFound } from "next/navigation";
import { PortalHome } from "@/components/portal-home";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform") notFound();
  return <PortalHome s={s} title="Staff workspace" upcoming={["Underwriting and memos (M8, M9)"]} />;
}
