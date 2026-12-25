import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { borrowerDeals, dealDocuments, myCompany } from "@msme/core";
import { GettingStarted, type Step } from "@/components/getting-started";
import { PortalHome } from "@/components/portal-home";
import { requireSession } from "@/lib/session";

export default async function Page() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower") notFound();
  let checklist: React.ReactNode = null;
  if (hasPermissionInActiveOrg(s.principal, "consent.manage") && s.principal.memberships.some((m) => m.orgId === s.principal.activeOrgId && m.roleKey === "borrower_admin")) {
    const [company, deals] = await Promise.all([myCompany(s.ctx), hasPermissionInActiveOrg(s.principal, "document.upload") ? borrowerDeals(s.ctx) : Promise.resolve([])]);
    const docs = deals[0] ? await dealDocuments(s.ctx, deals[0].id) : null;
    const steps: Step[] = [
      { label: "Add your company details", done: Boolean(company.profile), href: "/borrower/company", hint: "Registered name, CIN and GSTIN, address and sector. Synthetic values only in this test version." },
      { label: "Add your promoters and directors", done: company.people.length > 0, href: "/borrower/company", hint: "We run identity checks on each person, with their consent." },
      { label: "Give the consents we need to check your company", done: company.consents.some((c) => c.status === "active" && !c.subjectPersonId), href: "/borrower/consents", hint: "For example bureau and GST data. You can withdraw a consent at any time." },
      {
        label: "Upload your documents",
        done: Boolean(docs?.complete),
        href: deals[0] ? "/borrower/documents" : undefined,
        hint: deals[0] ? "The checklist on the Documents page shows what is still needed." : "Your relationship manager opens your loan request first; the document checklist appears then.",
      },
    ];
    checklist = <GettingStarted steps={steps} />;
  }
  return <PortalHome s={s} title="Borrower portal" intro={checklist} />;
}
