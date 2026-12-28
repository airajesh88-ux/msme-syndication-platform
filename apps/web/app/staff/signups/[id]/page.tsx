import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { canApproveSignupAlone, getSignup, LENDER_TYPES, PARTNER_KINDS, SIGNUP_PROFILES, SIGNUP_STATUS_LABELS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, btnDangerCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { approveSignupAction, rejectSignupAction } from "../actions";

const rupees = (n: unknown) => (typeof n === "number" ? `₹${n.toLocaleString("en-IN")}` : "—");

export default async function SignupPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "signup.review")) notFound();
  const { id } = await params;
  const { application: a, account, similar, orgHref } = await getSignup(s.ctx, id).catch(() => notFound());
  const d = a.details as Record<string, unknown>;
  const alone = a.profileType !== "partner" && canApproveSignupAlone(s.ctx);
  const facts: [string, string][] = [
    ["Signed up as", SIGNUP_PROFILES[a.profileType].label],
    ["Contact", `${a.contactName} (${a.email})`],
    ["Email confirmed", account.emailVerified ? "Yes, with a code" : "No"],
    ["Second factor", account.secondFactor ? "Set up" : "Not set up"],
    ["City", String(d.city ?? "—")],
  ];
  if (a.profileType === "borrower") facts.push(["Sector", String(d.sector ?? "—")], ["Yearly turnover", String(d.turnoverBand ?? "—")], ["Loan needed", rupees(d.amountRupees)], ["Purpose", String(d.purpose || "—")]);
  if (a.profileType === "lender") facts.push(["Kind of lender", LENDER_TYPES[d.lenderType as keyof typeof LENDER_TYPES] ?? "—"], ["Website", String(d.website || "—")], ["Note", String(d.note || "—")]);
  if (a.profileType === "partner") facts.push(["Kind of partner", PARTNER_KINDS[d.partnerKind as keyof typeof PARTNER_KINDS] ?? "—"], ["Note", String(d.note || "—")]);
  const what = {
    borrower: "Approving creates the company as a borrower, makes this person its borrower admin, and adds it to Leads as a new lead for a relationship manager to qualify.",
    lender: "Approving creates the lender with a lender code and the default fee, and makes this person its lender admin. They then add entity details and signatories for the usual checks and agreement.",
    partner: "Approving creates the referral partner with the default fee and sends them the referral agreement to accept. They can refer businesses once it is accepted.",
  }[a.profileType];
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link href="/staff/signups" className="text-blue-800 underline">Sign-ups</Link></p>
        <h1>{a.orgName ?? "(no name yet)"}</h1>
        <p className="text-sm"><Badge>{SIGNUP_STATUS_LABELS[a.status] ?? a.status}</Badge> · sent {fmtDate(a.submittedAt)} · account made {fmtDate(account.createdAt)}</p>
        {similar.length > 0 && (a.status === "submitted" || a.status === "approval_pending") && (
          <Alert tone="warn">An organisation with a very similar name is already on the platform: {similar.map((x) => `${x.name} (${x.type})`).join(", ")}. If it is the same one, turn this down and invite the person into it instead.</Alert>
        )}
        <Card title="What they told us">
          <dl className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[12rem_1fr]">
            {facts.map(([k, v]) => <Fragment key={k}><dt className="text-slate-500">{k}</dt><dd>{v}</dd></Fragment>)}
          </dl>
          <p className="mt-3 text-xs text-slate-500">Nothing here has been verified yet beyond the email address. Entity, identity and bank checks happen in the usual onboarding after approval.</p>
        </Card>
        {a.status === "submitted" ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Approve">
              <p className="mb-2 text-sm text-slate-600">
                {what}
                {alone
                  ? " As a C-level executive you can approve this alone; it takes effect at once, is recorded in the audit log as a sole approval, and risk and compliance are told."
                  : a.profileType !== "partner" && " A second person must check it before it takes effect."}
              </p>
              <ActionForm action={approveSignupAction} submit={a.profileType === "partner" ? "Approve" : alone ? "Approve now (C-level)" : "Approve and send for a second check"}>
                <input type="hidden" name="id" value={a.id} />
                <Field label="Why you are approving"><textarea name="reason" required minLength={5} rows={2} className={inputCls} placeholder="For example: spoke to the director on the phone; company matches MCA records" /></Field>
              </ActionForm>
            </Card>
            <Card title="Turn down">
              <p className="mb-2 text-sm text-slate-600">The applicant sees your reason and can start a new profile, so write it for them.</p>
              <ActionForm action={rejectSignupAction} submit="Turn down" submitClassName={btnDangerCls}>
                <input type="hidden" name="id" value={a.id} />
                <Field label="Reason the applicant will see"><textarea name="reason" required minLength={5} rows={2} className={inputCls} /></Field>
              </ActionForm>
            </Card>
          </div>
        ) : a.status === "approval_pending" ? (
          <>
            <Alert tone="info">Approved by a reviewer ({a.decisionReason}). Waiting for a second check under Admin, Approvals{alone ? ", or your approval below" : ""}.</Alert>
            {alone && (
              <Card title="Approve now (C-level)">
                <p className="mb-2 text-sm text-slate-600">{what} Your approval settles it at once; the waiting second check is closed. It is recorded in the audit log and risk and compliance are told.</p>
                <ActionForm action={approveSignupAction} submit="Approve now (C-level)">
                  <input type="hidden" name="id" value={a.id} />
                  <Field label="Why you are approving"><textarea name="reason" required minLength={5} rows={2} className={inputCls} /></Field>
                </ActionForm>
              </Card>
            )}
          </>
        ) : a.decisionReason ? (
          <Card title="Decision">
            {a.status === "approved" && a.profileType !== "partner" && !a.changeRequestId && (
              <p className="mb-1 text-sm font-medium">Approved alone by a C-level executive, without a second check. Recorded in the audit log; risk and compliance were told.</p>
            )}
            <p className="text-sm">{a.decisionReason}</p>
            <p className="text-xs text-slate-500">{fmtDate(a.decidedAt)}</p>
            {orgHref && <p className="mt-2 text-sm"><Link href={orgHref} className="text-blue-800 underline">Open {a.orgName}</Link></p>}
          </Card>
        ) : null}
      </div>
    </AppShell>
  );
}
