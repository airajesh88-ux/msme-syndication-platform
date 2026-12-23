import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { borrowerMandates } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { signMandateAction } from "./actions";

export default async function MandatesPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower" || !hasPermissionInActiveOrg(s.principal, "document.sign")) notFound();
  const rows = await borrowerMandates(s.ctx);
  const isAdmin = s.principal.memberships.some((m) => m.orgId === s.principal.activeOrgId && m.roleKey === "borrower_admin");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Mandate letters</h1>
        <p className="text-sm text-slate-600">Signing records your name, the time, your network address and a fingerprint of the letter. A signed letter cannot be changed. The signature here is a test signature: no e-sign provider is connected yet.</p>
        {rows.length === 0 && <Card><p className="text-sm text-slate-600">No mandate letters yet.</p></Card>}
        {rows.map(({ letter, dealCode, dealName }) => (
          <Card key={letter.id} title={`${dealCode} · ${dealName} · version ${letter.docVersion}`} actions={<Badge tone={letter.status === "signed" ? "green" : letter.status === "sent" ? "amber" : "slate"}>{letter.status === "sent" ? "waiting for your signature" : letter.status === "signed" ? "signed" : "replaced"}</Badge>}>
            <p className="mb-2 text-xs text-slate-500">Arrangement fee on the full amount: {fmtPaise(letter.feePaise)} plus GST. Sent {fmtDate(letter.sentAt)}. Fingerprint {letter.sha256.slice(0, 16)}…</p>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">{letter.body}</pre>
            {letter.status === "signed" && <p className="mt-2 text-sm">Signed by {letter.signedName} on {fmtDate(letter.signedAt)}.</p>}
            {letter.status === "sent" && (isAdmin ? (
              <ActionForm action={signMandateAction} submit="Sign the letter" className="mt-3 space-y-2">
                <input type="hidden" name="letterId" value={letter.id} />
                <Field label="Your full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" required /> I am authorised to sign for the company, and I agree to this letter</label>
              </ActionForm>
            ) : <p className="mt-2 text-sm text-slate-600">Your company's admin signs this letter.</p>)}
          </Card>
        ))}
      </div>
    </AppShell>
  );
}
