import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { CONSENT_PURPOSE_KEYS, CONSENT_PURPOSES, myConsents } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, fmtDate } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { giveConsentAction, withdrawConsentAction } from "../actions";

export default async function ConsentsPage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower" || !hasPermissionInActiveOrg(s.principal, "consent.manage")) notFound();
  const { me, isAdmin, consents } = await myConsents(s.ctx);
  const purposes = CONSENT_PURPOSE_KEYS.filter((k) => (CONSENT_PURPOSES[k].scope === "company" ? isAdmin : Boolean(me)));
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Consents</h1>
        <p className="text-sm text-slate-600">Nothing is fetched about your company or about you without a current consent. Each consent lasts for a set time and you can withdraw it at any time; data already fetched stays on record. Every use is logged and shown below.</p>
        {purposes.length === 0 && <Card><p className="text-sm text-slate-600">There are no consents for you to give. Personal consents appear here once your company lists you with this email.</p></Card>}
        {purposes.map((k) => {
          const def = CONSENT_PURPOSES[k];
          const current = consents.find((c) => c.purpose === k && c.status === "active");
          const history = consents.filter((c) => c.purpose === k);
          return (
            <Card key={k} title={def.label} actions={current ? <Badge tone="green">given, until {fmtDate(current.expiresAt)}</Badge> : <Badge>not given</Badge>}>
              <p className="text-sm text-slate-700">{def.text}</p>
              <div className="mt-3 flex flex-wrap gap-3">
                {current ? (
                  <ActionForm action={withdrawConsentAction} submit="Withdraw" submitClassName={btnSecondaryCls} confirm="Withdraw this consent? Checks that need it will stop.">
                    <input type="hidden" name="consentId" value={current.id} />
                  </ActionForm>
                ) : (
                  <ActionForm action={giveConsentAction} submit="Give consent" className="flex flex-wrap items-center gap-3">
                    <input type="hidden" name="purpose" value={k} />
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" required /> {def.scope === "company" ? "I am authorised to give this for the company, and I agree" : "I agree, for myself"}</label>
                  </ActionForm>
                )}
              </div>
              {history.length > 0 && (
                <details className="mt-2 text-xs"><summary className="cursor-pointer text-blue-700">History</summary>
                  <ul className="mt-1 space-y-1">{history.map((c) => <li key={c.id}>Given {fmtDate(c.givenAt)} · {c.status}{c.withdrawnAt ? ` on ${fmtDate(c.withdrawnAt)}` : ""} · expires {fmtDate(c.expiresAt)}</li>)}</ul>
                </details>
              )}
            </Card>
          );
        })}
      </div>
    </AppShell>
  );
}
