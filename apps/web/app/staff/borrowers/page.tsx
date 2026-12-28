import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { listBorrowers } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Badge, Card } from "@/components/ui";
import { requireSession } from "@/lib/session";

const kyb: Record<string, string> = { verified: "Verified", failed: "Failed", manual_review: "Manual review", not_started: "Not checked" };

export default async function BorrowersPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "borrower.view")) notFound();
  const rows = await listBorrowers(s.ctx);
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Borrowers</h1>
        <p className="text-sm text-slate-600">Every borrower company on the platform. Open one to see its details, contacts, agreements, deals and documents in one place. Opening a borrower is recorded as a data access.</p>
        <Card>
          {rows.length === 0 ? <p className="text-sm text-slate-600">No borrowers yet.</p> : (
            <table>
              <thead><tr><th>Company</th><th>Legal name</th><th>Entity check</th><th>Deals</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id}>
                    <td><Link className="text-blue-700 underline" href={`/staff/borrowers/${b.id}`}>{b.name}</Link></td>
                    <td>{b.legal_name ?? "Not given yet"}</td>
                    <td><Badge tone={b.kyb_status === "verified" ? "green" : b.kyb_status === "failed" ? "red" : "amber"}>{kyb[b.kyb_status ?? "not_started"] ?? b.kyb_status}</Badge></td>
                    <td>{b.deals} ({b.open_deals} open)</td>
                    <td>{b.status === "active" ? "Active" : b.status}</td>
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
