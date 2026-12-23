import { notFound } from "next/navigation";
import { PortalHome } from "@/components/portal-home";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower") notFound();
  return <PortalHome s={s} title="Borrower portal" upcoming={["Company onboarding and KYC (M5)", "Consents and document checklist (M5)", "Lender questions as tasks (M10)"]} />;
}
