import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { listSignups, SIGNUP_PROFILES, SIGNUP_STATUS_LABELS } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, fmtDate } from "@/components/ui";
import { requireSession } from "@/lib/session";

const tone = (s: string) => (s === "approved" ? "green" : s === "rejected" ? "red" : s === "submitted" ? "amber" : s === "approval_pending" ? "blue" : "slate");
const FILTERS = [
  { key: "open", label: "To review" },
  { key: "draft", label: "Not sent yet" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Turned down" },
] as const;

export default async function SignupsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "signup.review")) notFound();
  const { show } = await searchParams;
  const filter = FILTERS.some((f) => f.key === show) ? show! : "open";
  const rows = await listSignups(s.ctx, filter);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Sign-ups</h1>
        <p className="text-sm text-slate-600">
          Borrowers, lenders and referral partners who created their own account. They see nothing until approved. A borrower or lender becomes its organisation&apos;s admin, so a second person (platform admin or risk and compliance) checks that approval under Admin, Approvals.
        </p>
        <nav className="flex gap-3 text-sm">
          {FILTERS.map((f) => (
            <Link key={f.key} href={`/staff/signups?show=${f.key}`} className={f.key === filter ? "font-semibold text-blue-800" : "text-slate-600 underline"}>{f.label}</Link>
          ))}
        </nav>
        <Card>
          {rows.length === 0 ? <p className="text-sm text-slate-600">Nothing here.</p> : (
            <table>
              <thead><tr><th>Organisation</th><th>Type</th><th>Contact</th><th>Sent</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/staff/signups/${r.id}`} className="font-medium text-blue-800 underline">{r.orgName ?? "(no name yet)"}</Link></td>
                    <td>{SIGNUP_PROFILES[r.profileType].label}</td>
                    <td>{r.contactName}<div className="text-xs text-slate-500">{r.email}</div></td>
                    <td>{fmtDate(r.submittedAt)}</td>
                    <td><Badge tone={tone(r.status)}>{SIGNUP_STATUS_LABELS[r.status] ?? r.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
