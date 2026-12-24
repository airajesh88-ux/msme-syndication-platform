import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { listUsers } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { btnSecondaryCls, Card, Field, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { startViewAsAction } from "./actions";

/** Support: find a borrower, lender, partner or agency user and open a read-only view with a reason. */
export default async function SupportPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "view_as.start")) notFound();
  const { q } = await searchParams;
  const found = q && q.trim().length >= 3 ? await listUsers(s.ctx, q.trim()) : null;
  const external = found ? found.filter((u) => u.memberships.length > 0 && u.memberships.every((m) => m.orgType !== "platform")) : [];
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Support</h1>
        <Card title="Find the person who asked for help">
          <p className="mb-2 text-sm text-slate-600">You can open a read-only view of a borrower, lender, partner or agency user's account for 30 minutes. Give the reason; the person is emailed, and every look is recorded.</p>
          <form method="get" className="flex gap-2">
            <input name="q" defaultValue={q} minLength={3} placeholder="Email or name" aria-label="Email or name" className={inputCls} />
            <button type="submit" className={btnSecondaryCls}>Search</button>
          </form>
        </Card>
        {found && (
          <Card title={`${external.length} matching user(s)`}>
            <ul className="space-y-2 text-sm">
              {external.map((u) => (
                <li key={u.id} className="rounded border border-slate-200 p-2">
                  <div><strong>{u.name}</strong> <span className="text-slate-500">{u.email}</span> · {u.memberships.map((m) => m.orgName).join(", ")}</div>
                  <ActionForm action={startViewAsAction} submit="Open read-only view" submitClassName={btnSecondaryCls} className="mt-1 flex flex-wrap items-end gap-2">
                    <input type="hidden" name="targetUserId" value={u.id} />
                    <Field label="Reason"><input name="reason" required minLength={15} placeholder="Ticket or what they asked" className={`${inputCls} w-96`} /></Field>
                  </ActionForm>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
