import Link from "next/link";
import { redirect } from "next/navigation";
import { LENDER_TYPES, mySignup, PARTNER_KINDS, SIGNUP_PROFILES, SIGNUP_STATUS_LABELS, TURNOVER_BANDS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { SignOutButton } from "@/components/sign-out-button";
import { Alert, Badge, btnCls, btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { SECTORS } from "../staff/leads/labels";
import { acceptWelcomeTermsAction, restartAction, saveDetailsAction, submitAction, withdrawAction } from "./actions";

export const metadata = { title: "Your profile · MSME Syndication" };

const NEXT_AFTER_APPROVAL: Record<string, string> = {
  borrower: "Once approved, you upload your company documents and give the consents we need, and a relationship manager contacts you about your loan.",
  lender: "Once approved, you add your entity details and authorised signatories, sign the fee agreement and set out the deals you want to see.",
  partner: "Once approved, you accept your referral agreement and can start referring businesses.",
};

export default async function WelcomePage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind !== "applicant") redirect("/");
  const c = await mySignup(s.user.id);
  if (!c) redirect("/no-access");
  const app = c.application;
  const profile = SIGNUP_PROFILES[app.profileType];
  const d = app.details as Record<string, string | number | undefined>;
  const done = c.steps.filter((x) => x.done).length;
  const current = c.steps.find((x) => !x.done && (x.required || x.key === "security"))?.key;
  const editable = app.status === "draft";

  return (
    <main className="mx-auto mt-10 max-w-2xl space-y-4 px-4 pb-16">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link href="/welcome" className="text-sm font-semibold text-blue-800">MSME Syndication</Link>
          <h1 className="mt-1">Welcome, {s.user.name.split(" ")[0]}</h1>
          <p className="text-sm text-slate-600">{profile.label} profile{app.orgName ? ` for ${app.orgName}` : ""} · <Badge tone={app.status === "rejected" ? "red" : app.status === "draft" ? "slate" : "blue"}>{SIGNUP_STATUS_LABELS[app.status]}</Badge></p>
        </div>
        <SignOutButton />
      </div>

      {app.status === "draft" && (
        <Card>
          <p className="text-sm"><strong>{done} of {c.steps.length} steps done.</strong> Your answers are saved as you go, so you can sign out and come back any time.</p>
          <div className="mt-2 h-2 rounded bg-slate-100" aria-hidden><div className="h-2 rounded bg-blue-600" style={{ width: `${(done / c.steps.length) * 100}%` }} /></div>
          <ol className="mt-3 space-y-1 text-sm">
            {c.steps.map((x, i) => (
              <li key={x.key} className={x.key === current ? "font-medium text-blue-900" : x.done ? "text-slate-500" : ""}>
                <span aria-hidden>{x.done ? "✓" : `${i + 1}.`}</span> {x.label}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {(app.status === "submitted" || app.status === "approval_pending") && (
        <Alert tone="info">
          Thank you. We received your profile on {fmtDate(app.submittedAt)} and someone on our team is checking it. We will email {app.email} when it is done; you do not need to do anything until then. {NEXT_AFTER_APPROVAL[app.profileType]}
        </Alert>
      )}

      {app.status === "rejected" && (
        <Card title="We could not approve this profile">
          <p className="text-sm">The reviewer wrote:</p>
          <blockquote className="my-2 border-l-4 border-slate-300 pl-3 text-sm text-slate-700">{app.decisionReason}</blockquote>
          <p className="mb-3 text-sm text-slate-600">If something needs correcting, start a new profile. Your account stays as it is.</p>
          <ActionForm action={restartAction} submit="Start a new profile" className="flex flex-wrap items-end gap-3">
            <Field label="As">
              <select name="profileType" defaultValue={app.profileType} className={inputCls}>
                {Object.entries(SIGNUP_PROFILES).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
              </select>
            </Field>
          </ActionForm>
        </Card>
      )}

      {app.status === "withdrawn" && (
        <Card title="You withdrew your profile">
          <ActionForm action={restartAction} submit="Start a new profile" className="flex flex-wrap items-end gap-3">
            <Field label="As">
              <select name="profileType" defaultValue={app.profileType} className={inputCls}>
                {Object.entries(SIGNUP_PROFILES).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
              </select>
            </Field>
          </ActionForm>
        </Card>
      )}

      {editable && (
        <>
          <Card title={`${c.secondFactor ? "✓ " : ""}Protect your account`}>
            {c.secondFactor ? (
              <p className="text-sm text-slate-600">Done. You will confirm sign-ins with your passkey or authenticator app.</p>
            ) : (
              <>
                <p className="mb-3 text-sm text-slate-600">
                  {profile.needsSecondFactor ? "Needed before you send your profile. " : "Recommended. "}
                  A passkey uses your phone or computer&apos;s fingerprint, face or PIN and takes one tap. An authenticator app shows a 6-digit code instead.
                </p>
                <Link href="/welcome/security" className={btnCls}>Set it up</Link>
              </>
            )}
          </Card>

          <Card title={`${c.steps.find((x) => x.key === "details")?.done ? "✓ " : ""}About your organisation`}>
            <ActionForm action={saveDetailsAction} submit="Save" className="grid gap-3 md:grid-cols-2">
              <Field label="Organisation name"><input name="orgName" required minLength={3} maxLength={160} defaultValue={app.orgName ?? ""} className={inputCls} /></Field>
              <Field label="Your name"><input name="contactName" required minLength={2} maxLength={120} defaultValue={app.contactName} className={inputCls} /></Field>
              {app.profileType === "borrower" && (
                <>
                  <Field label="City"><input name="city" required defaultValue={String(d.city ?? "")} className={inputCls} /></Field>
                  <Field label="Sector">
                    <select name="sector" required defaultValue={String(d.sector ?? "")} className={inputCls}>
                      <option value="" disabled>Choose…</option>
                      {SECTORS.map((x) => <option key={x}>{x}</option>)}
                    </select>
                  </Field>
                  <Field label="Yearly turnover">
                    <select name="turnoverBand" required defaultValue={String(d.turnoverBand ?? "")} className={inputCls}>
                      <option value="" disabled>Choose…</option>
                      {TURNOVER_BANDS.map((x) => <option key={x}>{x}</option>)}
                    </select>
                  </Field>
                  <Field label="Loan amount needed (₹)" hint="A rough figure is fine"><input name="amountRupees" type="number" min={100000} step={1} required defaultValue={d.amountRupees ? String(d.amountRupees) : ""} className={inputCls} /></Field>
                  <div className="md:col-span-2"><Field label="What is the loan for? (optional)"><textarea name="purpose" maxLength={1000} defaultValue={String(d.purpose ?? "")} className={inputCls} rows={2} /></Field></div>
                </>
              )}
              {app.profileType === "lender" && (
                <>
                  <Field label="Kind of lender">
                    <select name="lenderType" required defaultValue={String(d.lenderType ?? "")} className={inputCls}>
                      <option value="" disabled>Choose…</option>
                      {Object.entries(LENDER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </Field>
                  <Field label="City"><input name="city" required defaultValue={String(d.city ?? "")} className={inputCls} /></Field>
                  <Field label="Website (optional)"><input name="website" type="url" placeholder="https://" defaultValue={String(d.website ?? "")} className={inputCls} /></Field>
                  <div className="md:col-span-2"><Field label="Anything we should know? (optional)" hint="For example the ticket sizes or sectors you lend to"><textarea name="note" maxLength={1000} defaultValue={String(d.note ?? "")} className={inputCls} rows={2} /></Field></div>
                </>
              )}
              {app.profileType === "partner" && (
                <>
                  <Field label="What kind of partner are you?">
                    <select name="partnerKind" required defaultValue={String(d.partnerKind ?? "")} className={inputCls}>
                      <option value="" disabled>Choose…</option>
                      {Object.entries(PARTNER_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </Field>
                  <Field label="City"><input name="city" required defaultValue={String(d.city ?? "")} className={inputCls} /></Field>
                  <div className="md:col-span-2"><Field label="Anything we should know? (optional)" hint="For example the kinds of businesses you work with"><textarea name="note" maxLength={1000} defaultValue={String(d.note ?? "")} className={inputCls} rows={2} /></Field></div>
                </>
              )}
              <p className="text-xs text-slate-500 md:col-span-2">Please do not enter PAN, bank account or Aadhaar numbers here. We ask for documents after approval, in a protected area.</p>
            </ActionForm>
          </Card>

          <Card title={`${c.termsAccepted ? "✓ " : ""}${c.terms.title}`}>
            {c.termsAccepted ? (
              <p className="text-sm text-slate-600">Accepted (version {c.terms.version}).</p>
            ) : (
              <>
                <div className="max-h-60 overflow-y-auto whitespace-pre-line rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{c.terms.body}</div>
                <p className="my-2 text-xs text-slate-500">Version {c.terms.version}. We record the version you accept and when.</p>
                <ActionForm action={acceptWelcomeTermsAction} submit="I have read and accept these terms">
                  <input type="hidden" name="version" value={c.terms.version} />
                </ActionForm>
              </>
            )}
          </Card>

          <Card title="Send for review">
            {c.canSubmit ? (
              <p className="mb-3 text-sm text-slate-600">Everything is ready. Once you send it you cannot edit it, and we usually review profiles within two working days.</p>
            ) : (
              <p className="mb-3 text-sm text-slate-600">Finish the steps above first. The button works once they are done.</p>
            )}
            <div className="flex flex-wrap items-start gap-3">
              {c.canSubmit && <ActionForm action={submitAction} submit="Send my profile for review" />}
              <ActionForm action={withdrawAction} submit="Withdraw this profile" submitClassName={btnSecondaryCls} confirm="Withdraw this profile? You can start a new one afterwards." />
            </div>
          </Card>
        </>
      )}
    </main>
  );
}
