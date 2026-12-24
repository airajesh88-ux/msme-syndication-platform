import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { LENDER_STATUS_LABELS, lenderPortal } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, Card } from "@/components/ui";
import { requireSession } from "@/lib/session";

export default async function LenderHome() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender") notFound();
  const p = hasPermissionInActiveOrg(s.principal, "lender.profile.view") ? await lenderPortal(s.ctx) : null;
  const steps = p
    ? [
        { label: "Entity details and PAN", done: Boolean(p.lender.legalName && p.lender.panLast4) },
        { label: "Entity check by the arranger", done: p.lender.kybStatus === "verified" },
        { label: "An authorised signatory, identity checked", done: p.signatories.some((x) => x.kycStatus === "verified") },
        { label: "Fee and non-circumvention agreement signed", done: p.agreements.some((a) => a.status === "signed") },
        { label: "Requirement profile approved", done: Boolean(p.active) },
      ]
    : [];
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Lender portal</h1>
        {!p ? (
          <Alert tone="info">Your organisation is not set up as a lender yet. Your contact at the arranger can add you.</Alert>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Lender code <code>{p.lender.code}</code> · <Badge tone={p.lender.status === "active" ? "green" : p.lender.status === "suspended" ? "red" : "amber"}>{LENDER_STATUS_LABELS[p.lender.status] ?? p.lender.status}</Badge>
            </p>
            {p.lender.status === "suspended" && <Alert tone="warn">Your access to deals is paused. Your contact at the arranger can tell you more.</Alert>}
            <Card title="Getting set up">
              <ol className="space-y-1 text-sm">
                {steps.map((x) => (
                  <li key={x.label}>{x.done ? "✓" : "○"} {x.label}</li>
                ))}
              </ol>
              <p className="mt-3 text-sm"><Link className="text-blue-700 underline" href="/lender/onboarding">Onboarding</Link> · <Link className="text-blue-700 underline" href="/lender/profile">Requirement profile</Link></p>
            </Card>
            <Card title="Deals shared with you">
              {p.lender.status !== "active" ? (
                <p className="text-sm text-slate-600">You will see deals here once your agreement is signed and the arranger shares a deal with you.</p>
              ) : p.visibleDeals.length === 0 ? (
                <p className="text-sm text-slate-600">No deals shared with you yet. Deal rooms with teasers and confidentiality terms arrive in a later release.</p>
              ) : (
                <ul className="text-sm">{p.visibleDeals.map((d) => <li key={d.id}>{d.code} · {d.name}</li>)}</ul>
              )}
            </Card>
          </>
        )}
      </div>
    </AppShell>
  );
}
