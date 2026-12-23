import { notFound } from "next/navigation";
import { PortalHome } from "@/components/portal-home";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender") notFound();
  return <PortalHome s={s} title="Lender portal" upcoming={["Requirement profile (M6)", "Deal rooms after NDA (M10)", "Commitments and reports (M10, M12)"]} />;
}
