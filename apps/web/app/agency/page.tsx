import { notFound } from "next/navigation";
import { PortalHome } from "@/components/portal-home";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "agency") notFound();
  return <PortalHome s={s} title="Agency workspace" upcoming={["Assigned valuation and legal tasks (M8)"]} />;
}
