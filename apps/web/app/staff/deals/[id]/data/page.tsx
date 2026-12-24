import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { CHECK_LABELS, dealData, DomainError, FIELD_LABELS, MANUAL_FIELDS, PULL_KINDS } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { crossCheckAction, enterFigureAction, pullAllAction, pullOneAction, readStatementAction } from "./actions";

const SOURCE_LABELS: Record<string, string> = { gst: "GST network", mca: "MCA", litigation: "Litigation search", account_aggregator: "Account Aggregator", bank_statement_upload: "Uploaded bank statement", manual: "Keyed in by a person" };

function summarise(field: string, value: unknown): string {
  if (Array.isArray(value)) {
    if (field === "litigation.cases") return value.length === 0 ? "No cases found" : `${value.length} case(s): ${(value as { caseType: string; status: string }[]).map((c) => `${c.caseType} (${c.status})`).join("; ")}`;
    if (field === "mca.filings") return (value as { fiscalYear: string; revenuePaise: string }[]).map((f) => `${f.fiscalYear} revenue ${fmtPaise(f.revenuePaise)}`).join("; ");
    const total = (value as { paise?: string; creditsPaise?: string }[]).reduce((a, m) => a + BigInt(m.paise ?? m.creditsPaise ?? "0"), 0n);
    return `${value.length} months, total ${fmtPaise(total)}`;
  }
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v.paise === "string") return fmtPaise(v.paise);
    if (typeof v.summary === "string") return v.summary;
    if (field === "mca.master") return `${v.status}, incorporated ${v.incorporatedOn}, ${(v.directors as unknown[]).length} directors, ${v.openCharges} open charges`;
    return JSON.stringify(v).slice(0, 120);
  }
  return String(value);
}

export default async function DealDataPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await dealData(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const canPull = hasPermissionInActiveOrg(s.principal, "data.pull");
  const current = d.points.filter((p) => !p.supersededAt);
  const older = d.points.filter((p) => p.supersededAt);
  const openFallbacks = d.fallbacks.filter((t) => t.status === "open");
  const paused = d.health.filter((h) => h.state === "open");
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href={`/staff/deals/${id}`}>Back to {d.deal.code}</Link></p>
        <h1>{d.deal.code} · data and cross-checks</h1>
        <p className="text-sm text-slate-600">Every figure shows where it came from. Pulls need the borrower's current consent; a source that fails is retried and then becomes a task for a person.</p>
        {paused.length > 0 && <p className="text-sm text-amber-800">Paused after repeated failures: {paused.map((h) => `${h.adapter} until ${fmtDate(h.openedUntil)}`).join("; ")}.</p>}
        {canPull && (
          <Card title="Get data">
            <div className="flex flex-wrap gap-3">
              <ActionForm action={pullAllAction} submit="Run all pulls"><input type="hidden" name="dealId" value={id} /></ActionForm>
              {Object.entries(PULL_KINDS).map(([k, v]) => (
                <ActionForm key={k} action={pullOneAction} submit={v.label} submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={id} /><input type="hidden" name="kind" value={k} /></ActionForm>
              ))}
              <ActionForm action={readStatementAction} submit="Read uploaded bank statement" submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={id} /></ActionForm>
              <ActionForm action={crossCheckAction} submit="Run cross-checks" submitClassName={btnSecondaryCls}><input type="hidden" name="dealId" value={id} /></ActionForm>
            </div>
          </Card>
        )}
        {openFallbacks.length > 0 && (
          <Card title="Waiting for a person">
            <ul className="text-sm">{openFallbacks.map((t) => <li key={t.id}>{t.title} · due {fmtDate(t.dueAt)}</li>)}</ul>
          </Card>
        )}
        <Card title="Cross-checks">
          {d.checks.length === 0 ? <p className="text-sm text-slate-600">Not run yet.</p> : (
            <table>
              <thead><tr><th>Check</th><th>Result</th><th>Detail</th><th>Run</th></tr></thead>
              <tbody>
                {d.checks.map((c) => {
                  const det = c.detail as Record<string, unknown>;
                  const txt = c.status === "not_enough_data" ? `Needs ${(det.needs as string[]).join(" and ")}`
                    : c.check_key === "gst_vs_bank" ? `Bank credits are ${det.ratio}× GST sales over ${det.months} months (allowed ${(det.allowed as number[]).join(" to ")})`
                    : c.check_key === "aa_vs_upload" ? ((det.monthsOff as unknown[]).length ? `${(det.monthsOff as unknown[]).length} month(s) differ by more than ${det.tolerancePct}%` : "Every month agrees")
                    : `Audited ${fmtPaise(det.auditedPaise as string)} against filed ${fmtPaise(det.filedPaise as string)} (${det.differencePct}% apart, ${det.tolerancePct}% allowed)`;
                  return (
                    <tr key={c.id}><td>{CHECK_LABELS[c.check_key] ?? c.check_key}</td><td><Badge tone={c.status === "pass" ? "green" : c.status === "mismatch" ? "red" : "amber"}>{c.status === "pass" ? "Agree" : c.status === "mismatch" ? "Do not agree" : "Not enough data"}</Badge></td><td>{txt}</td><td>{fmtDate(c.ran_at)}</td></tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Figures">
          {current.length === 0 ? <p className="text-sm text-slate-600">No figures yet.</p> : (
            <table>
              <thead><tr><th>Figure</th><th>Value</th><th>Source</th><th>As of</th><th>Recorded</th></tr></thead>
              <tbody>
                {current.map((p) => (
                  <tr key={p.id} data-testid={`figure-${p.field}`}>
                    <td>{FIELD_LABELS[p.field] ?? p.field}</td>
                    <td>{summarise(p.field, p.value)}</td>
                    <td>{SOURCE_LABELS[p.source] ?? p.source}{p.adapter ? ` (${p.adapter})` : ""}{p.note ? ` · ${p.note}` : ""}</td>
                    <td>{p.asOf ?? "—"}</td>
                    <td>{fmtDate(p.fetchedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {older.length > 0 && <p className="mt-2 text-xs text-slate-500">{older.length} earlier figure(s) kept on record after newer ones arrived.</p>}
        </Card>
        {canPull && (
          <Card title="Key in a figure">
            <ActionForm action={enterFigureAction} submit="Record figure" className="grid gap-3 md:grid-cols-3">
              <input type="hidden" name="dealId" value={id} />
              <Field label="Figure"><select name="field" className={inputCls}>{MANUAL_FIELDS.map((f) => <option key={f} value={f}>{FIELD_LABELS[f]}</option>)}</select></Field>
              <Field label="Amount (₹)" hint="For audited figures and filed revenue"><input name="amountRupees" inputMode="decimal" className={inputCls} /></Field>
              <Field label="Monthly figures" hint="2026-01: 50000000, 2026-02: 52000000"><input name="months" className={inputCls} /></Field>
              <Field label="Cases (text)" hint="For litigation"><input name="text" className={inputCls} /></Field>
              <Field label="As of" hint="Year or month, optional"><input name="asOf" className={inputCls} /></Field>
              <Field label="Where it came from"><input name="note" required minLength={5} className={inputCls} /></Field>
            </ActionForm>
          </Card>
        )}
        <Card title="Recent pulls">
          {d.pulls.length === 0 ? <p className="text-sm text-slate-600">None yet.</p> : (
            <table>
              <thead><tr><th>Pull</th><th>Source</th><th>Result</th><th>Tries</th><th>When</th></tr></thead>
              <tbody>{d.pulls.map((p) => <tr key={p.id}><td>{PULL_KINDS[p.kind as keyof typeof PULL_KINDS]?.label ?? p.kind}</td><td>{p.adapter}</td><td><Badge tone={p.status === "succeeded" ? "green" : "red"}>{p.status}</Badge>{p.error ? ` ${p.error}` : ""}</td><td>{p.attempts}</td><td>{fmtDate(p.occurredAt)}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
