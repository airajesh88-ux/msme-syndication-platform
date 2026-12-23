import { notFound } from "next/navigation";
import { PortalHome } from "@/components/portal-home";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "partner") notFound();
  return <PortalHome s={s} title="Partner portal" upcoming={["Refer a lead and track its status (M4)"]} />;
}
