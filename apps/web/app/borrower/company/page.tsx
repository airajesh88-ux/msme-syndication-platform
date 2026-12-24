import { notFound } from "next/navigation";
import { CONSTITUTIONS, myCompany } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { inviteGuarantorAction, personAction, profileAction } from "../actions";

const kycTone = { verified: "green", manual_review: "amber", failed: "red", not_started: "slate" } as const;
const kycLabel = { verified: "verified", manual_review: "being checked by hand", failed: "could not be verified", not_started: "not checked yet" } as const;

export default async function CompanyPage() {
  const s = await requireSession();
  const isAdmin = s.principal.memberships.some((m) => m.orgId === s.principal.activeOrgId && m.roleKey === "borrower_admin");
  if (s.principal.activeOrgType !== "borrower" || !isAdmin) notFound();
  const c = await myCompany(s.ctx);
  const p = c.profile;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Company record</h1>
        <p className="text-sm text-slate-600">These details are used for identity checks once you give consent under Consents. PAN numbers are stored encrypted; only the last four characters are shown. Synthetic details only in this proof of concept.</p>
        <Card title="Company" actions={p ? <Badge tone={kycTone[p.kybStatus as keyof typeof kycTone] ?? "slate"}>KYB {kycLabel[p.kybStatus as keyof typeof kycLabel] ?? p.kybStatus}</Badge> : undefined}>
          <ActionForm action={profileAction} submit="Save company details" className="grid gap-3 md:grid-cols-2">
            <Field label="Legal name"><input name="legalName" required minLength={3} defaultValue={p?.legalName ?? c.org?.name ?? ""} className={inputCls} /></Field>
            <Field label="Constitution"><select name="constitution" defaultValue={p?.constitution ?? CONSTITUTIONS[0]} className={inputCls}>{CONSTITUTIONS.map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Company PAN" hint={p?.panLast4 ? `Saved, ending ${p.panLast4}. Leave blank to keep it.` : "Like AAACC1234A"}><input name="pan" className={inputCls} autoComplete="off" /></Field>
            <Field label="GSTIN"><input name="gstin" defaultValue={p?.gstin ?? ""} className={inputCls} /></Field>
            <Field label="CIN (companies only)"><input name="cin" defaultValue={p?.cin ?? ""} className={inputCls} /></Field>
            <Field label="Date of incorporation"><input name="incorporatedOn" type="date" defaultValue={p?.incorporatedOn ?? ""} className={inputCls} /></Field>
            <Field label="Registered address"><input name="registeredAddress" defaultValue={p?.registeredAddress ?? ""} className={inputCls} /></Field>
          </ActionForm>
        </Card>
        <Card title="Promoters, directors and guarantors">
          {c.people.length === 0 && <p className="text-sm text-slate-600">No one listed yet. List every promoter and director; their identity is checked before analysis starts.</p>}
          <ul className="space-y-3">
            {c.people.map((person) => (
              <li key={person.id} className="rounded border border-slate-200 p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>{person.fullName}</strong>
                  {[person.isPromoter && "promoter", person.isDirector && "director", person.isGuarantor && "guarantor"].filter(Boolean).join(", ")}
                  {person.panLast4 && <span className="text-xs text-slate-500">PAN ending {person.panLast4}</span>}
                  <Badge tone={kycTone[person.kycStatus as keyof typeof kycTone] ?? "slate"}>KYC {kycLabel[person.kycStatus as keyof typeof kycLabel] ?? person.kycStatus}</Badge>
                  {person.invitationId && <Badge>invited</Badge>}
                </div>
                {(person.isGuarantor || person.isPromoter) && person.email && !person.invitationId && (
                  <ActionForm action={inviteGuarantorAction} submit="Invite to give their own consent" submitClassName={btnSecondaryCls} className="mt-2">
                    <input type="hidden" name="personId" value={person.id} />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
          <h3 className="mt-4 text-sm font-semibold">Add a person</h3>
          <ActionForm action={personAction} submit="Add person" submitClassName={btnSecondaryCls} className="mt-2 grid gap-3 md:grid-cols-3">
            <Field label="Full name"><input name="fullName" required minLength={3} className={inputCls} /></Field>
            <Field label="Email (needed to invite a guarantor)"><input name="email" type="email" className={inputCls} /></Field>
            <Field label="PAN" hint="Like AAAPB1234K"><input name="pan" className={inputCls} autoComplete="off" /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isPromoter" /> Promoter</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isDirector" /> Director or partner</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isGuarantor" /> Guarantor</label>
          </ActionForm>
        </Card>
      </div>
    </AppShell>
  );
}
