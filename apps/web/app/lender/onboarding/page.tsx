import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { lenderPortal } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { addSignatoryAction, entityAction, removeSignatoryAction, signAgreementAction } from "../actions";

const kycTone = (s: string) => (s === "verified" ? "green" : s === "failed" ? "red" : "amber");
const kycLabel = (s: string) => ({ verified: "Verified", failed: "Failed", manual_review: "Under manual review", not_started: "Not checked yet" })[s] ?? s;

export default async function LenderOnboarding() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender" || !hasPermissionInActiveOrg(s.principal, "lender.profile.view")) notFound();
  const p = await lenderPortal(s.ctx);
  if (!p) return <AppShell s={s}><Alert tone="info">Your organisation is not set up as a lender yet.</Alert></AppShell>;
  const canEdit = hasPermissionInActiveOrg(s.principal, "lender.profile.edit");
  const canSign = hasPermissionInActiveOrg(s.principal, "lender.agreement.sign");
  const pending = p.agreements.find((a) => a.status === "sent");
  const signed = p.agreements.find((a) => a.status === "signed");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Lender onboarding</h1>
        <Card title="Entity details">
          <p className="mb-2 text-sm">Entity check: <Badge tone={kycTone(p.lender.kybStatus)}>{kycLabel(p.lender.kybStatus)}</Badge>{p.lender.panLast4 && <> · PAN ending {p.lender.panLast4}</>}</p>
          {canEdit ? (
            <ActionForm action={entityAction} submit="Save details" className="grid gap-3 md:grid-cols-2">
              <Field label="Legal name"><input name="legalName" required minLength={3} defaultValue={p.lender.legalName ?? ""} className={inputCls} /></Field>
              <Field label="Regulator registration number" hint="Synthetic values only"><input name="regulatorRef" defaultValue={p.lender.regulatorRef ?? ""} className={inputCls} /></Field>
              <Field label="PAN" hint={p.lender.panLast4 ? "Leave blank to keep the PAN on file" : "Synthetic PANs only, like AAACX1234Q"}><input name="pan" className={inputCls} /></Field>
              <Field label="Registered address"><input name="registeredAddress" defaultValue={p.lender.registeredAddress ?? ""} className={inputCls} /></Field>
            </ActionForm>
          ) : <p className="text-sm text-slate-600">{p.lender.legalName}</p>}
        </Card>
        <Card title="Authorised signatories">
          {p.signatories.length === 0 ? <p className="text-sm text-slate-600">No signatories yet. Add at least one person who may sign for your organisation.</p> : (
            <table>
              <thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Identity check</th>{canEdit && <th />}</tr></thead>
              <tbody>
                {p.signatories.map((x) => (
                  <tr key={x.id}>
                    <td>{x.fullName}</td><td>{x.designation}</td><td>{x.email}</td>
                    <td><Badge tone={kycTone(x.kycStatus)}>{kycLabel(x.kycStatus)}</Badge></td>
                    {canEdit && <td><ActionForm action={removeSignatoryAction} submit="Remove" submitClassName={btnSecondaryCls}><input type="hidden" name="signatoryId" value={x.id} /></ActionForm></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {canEdit && (
            <ActionForm action={addSignatoryAction} submit="Add signatory" className="mt-3 grid gap-3 md:grid-cols-3">
              <Field label="Full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
              <Field label="Designation"><input name="designation" required className={inputCls} /></Field>
              <Field label="Work email" hint="Must match their sign-in email to sign"><input name="email" type="email" required className={inputCls} /></Field>
              <Field label="PAN" hint="Synthetic PANs only"><input name="pan" required className={inputCls} /></Field>
              <Field label="Authority (optional)" hint="For example, the board resolution reference"><input name="authorityRef" className={inputCls} /></Field>
            </ActionForm>
          )}
        </Card>
        <Card title="Fee and non-circumvention agreement">
          {signed ? (
            <p className="text-sm">Signed by {signed.signedName} on {fmtDate(signed.signedAt)} (version {signed.docVersion}).</p>
          ) : pending ? (
            <>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">{pending.body}</pre>
              {canSign && p.mySignatory?.kycStatus === "verified" ? (
                <ActionForm action={signAgreementAction} submit="Sign agreement" className="mt-3 space-y-2">
                  <input type="hidden" name="agreementId" value={pending.id} />
                  <Field label="Your full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" required /> I am an authorised signatory and I sign this agreement for my organisation</label>
                </ActionForm>
              ) : (
                <p className="mt-2 text-sm text-slate-600">An authorised signatory whose identity check is complete needs to sign it{p.mySignatory ? "; your check is not complete yet" : ""}.</p>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-600">The arranger sends the agreement once your entity and at least one signatory are verified. You will see no deals until it is signed.</p>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
