import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { countOpenSignups } from "@msme/core";
import { PortalHome } from "@/components/portal-home";
import { Alert } from "@/components/ui";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform") notFound();
  const waiting = hasPermissionInActiveOrg(s.principal, "signup.review") ? await countOpenSignups(s.ctx) : 0;
  const intro = waiting > 0 ? (
    <Alert tone="info">
      {waiting === 1 ? "1 new sign-up is" : `${waiting} new sign-ups are`} waiting for review. <Link href="/staff/signups" className="font-medium underline">Review sign-ups</Link>
    </Alert>
  ) : null;
  return <PortalHome s={s} title="Staff workspace" intro={intro} />;
}
