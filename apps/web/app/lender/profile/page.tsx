import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { DILIGENCE_ITEMS, LOAN_TYPES, lenderPortal, MEMO_FORMATS, MODEL_FORMATS, REPORTING, SECURITY_TYPES, type LenderProfile } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { ProfileDiff, ProfileView } from "@/components/profile-view";
import { Alert, Badge, btnSecondaryCls, Card, Field, fmtDate, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { SECTORS } from "../../staff/leads/labels";
import { proposeProfileAction, withdrawProfileAction } from "../actions";
import { paiseToCrore } from "../profile-form";

const statusTone = { active: "green", pending: "amber", superseded: "slate", rejected: "red", withdrawn: "slate" } as const;

function Checks({ name, options, selected }: { name: string; options: readonly string[] | Record<string, string>; selected: string[] }) {
  const entries = Array.isArray(options) ? options.map((o) => [o, o] as const) : Object.entries(options);
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {entries.map(([v, l]) => (
        <label key={v} className="flex items-center gap-1 text-sm"><input type="checkbox" name={name} value={v} defaultChecked={selected.includes(v)} /> {l}</label>
      ))}
    </div>
  );
}

export default async function LenderProfilePage() {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "lender" || !hasPermissionInActiveOrg(s.principal, "lender.profile.view")) notFound();
  const p = await lenderPortal(s.ctx);
  if (!p) return <AppShell s={s}><Alert tone="info">Your organisation is not set up as a lender yet.</Alert></AppShell>;
  const canEdit = hasPermissionInActiveOrg(s.principal, "lender.profile.edit");
  const base = ((p.pending ?? p.active)?.profile ?? p.template) as LenderProfile;
  const h = base.hardLimits;
  const haircut = (t: string) => base.security.find((x) => x.type === t)?.haircutPct;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Requirement profile</h1>
        <p className="text-sm text-slate-600">The arranger shows you only deals that meet your hard limits. Each change becomes a new version and applies once the arranger's checker approves it; earlier versions are kept.</p>
        <Card title={p.active ? `Current profile: version ${p.active.versionNo}` : "Current profile"}>
          {p.active ? <><ProfileView profile={p.active.profile as LenderProfile} /><p className="mt-2 text-xs text-slate-500">In force since {fmtDate(p.active.effectiveFrom)}.</p></> : <p className="text-sm text-slate-600">No approved profile yet. Propose your first version below.</p>}
        </Card>
        {p.pending && (
          <Card title={`Version ${p.pending.versionNo}: waiting for the arranger's approval`}>
            <p className="mb-2 text-sm">Your note: {p.pending.changeNote}</p>
            <ProfileDiff diff={p.pendingDiff} />
            {canEdit && p.pending.changeRequestId && (
              <ActionForm action={withdrawProfileAction} submit="Withdraw this change" submitClassName={btnSecondaryCls} className="mt-3">
                <input type="hidden" name="changeRequestId" value={p.pending.changeRequestId} />
              </ActionForm>
            )}
          </Card>
        )}
        {canEdit && !p.pending && (
          <Card title={p.active ? "Propose a change" : "Propose your first profile"}>
            <ActionForm action={proposeProfileAction} submit="Send for approval" className="space-y-4">
              <Field label="Loan types you offer"><Checks name="loanTypes" options={LOAN_TYPES} selected={h.loanTypes} /></Field>
              <Field label="Sectors you lend to"><Checks name="sectors" options={SECTORS} selected={h.sectors} /></Field>
              <Field label="Sectors you never lend to"><Checks name="excludedSectors" options={SECTORS} selected={h.excludedSectors} /></Field>
              <div className="grid gap-3 md:grid-cols-4">
                <Field label="States (comma separated)" hint="Blank means all of India"><input name="states" defaultValue={h.states.join(", ")} className={inputCls} /></Field>
                <Field label="Smallest ticket (₹ crore)"><input name="ticketMinCr" required inputMode="decimal" defaultValue={paiseToCrore(h.ticketMinPaise)} className={inputCls} /></Field>
                <Field label="Largest ticket (₹ crore)"><input name="ticketMaxCr" required inputMode="decimal" defaultValue={paiseToCrore(h.ticketMaxPaise)} className={inputCls} /></Field>
                <Field label="Minimum turnover (₹ crore)"><input name="minTurnoverCr" required inputMode="decimal" defaultValue={paiseToCrore(h.minTurnoverPaise)} className={inputCls} /></Field>
                <Field label="Shortest tenor (months)"><input name="tenorMin" type="number" required min={1} defaultValue={h.tenorMinMonths} className={inputCls} /></Field>
                <Field label="Longest tenor (months)"><input name="tenorMax" type="number" required min={1} defaultValue={h.tenorMaxMonths} className={inputCls} /></Field>
                <Field label="Minimum years in business"><input name="minVintage" type="number" step="0.5" required min={0} defaultValue={h.minVintageYears} className={inputCls} /></Field>
                <Field label="Minimum promoter bureau score"><input name="minBureau" type="number" required min={300} max={900} defaultValue={h.minBureauScore} className={inputCls} /></Field>
                <Field label="Minimum debt service cover (x)"><input name="minDscr" type="number" step="0.05" required min={0} defaultValue={h.minDscr} className={inputCls} /></Field>
                <Field label="Maximum debt to EBITDA (x)"><input name="maxDebtToEbitda" type="number" step="0.1" required min={0} defaultValue={h.maxDebtToEbitda} className={inputCls} /></Field>
                <Field label="Minimum security cover (x)"><input name="minCover" type="number" step="0.05" required min={0} defaultValue={h.minSecurityCover} className={inputCls} /></Field>
              </div>
              <Field label="Acceptable security and haircut (%)" hint="Leave blank for security you do not accept">
                <div className="grid gap-2 md:grid-cols-3">
                  {Object.entries(SECURITY_TYPES).map(([t, l]) => (
                    <label key={t} className="text-sm">{l}<input name={`haircut_${t}`} type="number" min={0} max={100} defaultValue={haircut(t) ?? ""} aria-label={`Haircut for ${l}`} className={inputCls} /></label>
                  ))}
                </div>
              </Field>
              <div className="grid gap-3 md:grid-cols-4">
                <Field label="Audited years needed"><input name="auditedYears" type="number" min={1} max={5} required defaultValue={base.diligence.auditedYears} className={inputCls} /></Field>
                <Field label="Memo format"><select name="memo" defaultValue={base.formats.memo} className={inputCls}>{Object.entries(MEMO_FORMATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                <Field label="Financial model format"><select name="model" defaultValue={base.formats.model} className={inputCls}>{Object.entries(MODEL_FORMATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                <Field label="Reporting"><select name="reporting" defaultValue={base.formats.reporting} className={inputCls}>{Object.entries(REPORTING).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                <Field label="Lowest rate (% a year)"><input name="rateMin" type="number" step="0.05" required defaultValue={base.pricing.rateMinBps / 100} className={inputCls} /></Field>
                <Field label="Highest rate (% a year)"><input name="rateMax" type="number" step="0.05" required defaultValue={base.pricing.rateMaxBps / 100} className={inputCls} /></Field>
              </div>
              <Field label="Diligence you need"><Checks name="diligence" options={DILIGENCE_ITEMS} selected={base.diligence.required} /></Field>
              <Field label="What changed and why"><input name="changeNote" required minLength={5} className={inputCls} /></Field>
            </ActionForm>
          </Card>
        )}
        <Card title="Version history">
          {p.versions.length === 0 ? <p className="text-sm text-slate-600">No versions yet.</p> : (
            <table>
              <thead><tr><th>Version</th><th>Status</th><th>Note</th><th>Proposed</th><th>Decided</th></tr></thead>
              <tbody>
                {p.versions.map((v) => (
                  <tr key={v.id}><td>{v.versionNo}</td><td><Badge tone={statusTone[v.status as keyof typeof statusTone] ?? "slate"}>{v.status}</Badge></td><td>{v.changeNote}{v.decisionNote ? ` · ${v.decisionNote}` : ""}</td><td>{fmtDate(v.createdAt)}</td><td>{fmtDate(v.decidedAt)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
