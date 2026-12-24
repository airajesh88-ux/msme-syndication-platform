import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { AGENCY_KINDS, DomainError, LINE_KEYS, METRICS, SECURITY_TYPES, STANDARD_LINES, underwritingView, VISIT_CHECKLIST } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { AppShell } from "@/components/app-shell";
import { Badge, btnSecondaryCls, Card, Field, fmtDate, fmtPaise, inputCls } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { SECTORS } from "../../../leads/labels";
import { assignAgencyAction, clearFlagAction, collateralAction, decideAgencyAction, fraudAction, gapAction, importAction, mappingAction, pillarAction, scoreAction, statementAction, termsAction, groupAction } from "./actions";
import { VisitForm } from "./visit-form";
import { visitAction } from "./actions";

const rupees = (p: string | undefined) => (p ? String(BigInt(p) / 100n) : "");
const fmtNum = (n: number | null | undefined, suffix = "") => (n === null || n === undefined ? "—" : `${n.toLocaleString("en-IN")}${suffix}`);

export default async function UnderwritingPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "platform" || !hasPermissionInActiveOrg(s.principal, "deal.view")) notFound();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const u = await underwritingView(s.ctx, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const can = hasPermissionInActiveOrg(s.principal, "underwriting.edit");
  const canAssign = hasPermissionInActiveOrg(s.principal, "agency.assign");
  const canClear = hasPermissionInActiveOrg(s.principal, "fraud.clear");
  const hidden = <input type="hidden" name="dealId" value={id} />;
  const r = u.ratios;
  const latest = u.statements[0];
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <p className="text-sm"><Link className="text-blue-700 underline" href={`/staff/deals/${id}`}>Back to {u.deal.code}</Link> · <Link className="text-blue-700 underline" href={`/staff/deals/${id}/data`}>Data and cross-checks</Link></p>
        <h1>{u.deal.code} · underwriting</h1>

        <Card title="Proposed terms">
          <p className="mb-2 text-sm">{fmtPaise(u.deal.amountPaise)} · {u.deal.loanType} · tenor {u.deal.tenorMonths ? `${u.deal.tenorMonths} months` : "not set"} · sector {u.deal.sector ?? "not set"}</p>
          {can && (
            <ActionForm action={termsAction} submit="Save terms" className="flex flex-wrap items-end gap-3">
              {hidden}
              <Field label="Tenor (months)"><input name="tenorMonths" type="number" min={1} max={360} required defaultValue={u.deal.tenorMonths ?? ""} className={`${inputCls} w-32`} /></Field>
              <Field label="Sector"><select name="sector" defaultValue={u.deal.sector ?? ""} className={inputCls}>{SECTORS.map((x) => <option key={x}>{x}</option>)}</select></Field>
            </ActionForm>
          )}
        </Card>

        <Card title={u.group.group ? `Promoter group · ${u.group.group.name}` : "Promoter group"}>
          <p className="mb-2 text-sm">Live exposure across the group: <strong data-testid="group-exposure">{fmtPaise(u.group.totalPaise)}</strong></p>
          {u.group.group && (
            <ul className="mb-2 text-sm">{u.group.members.map((m) => <li key={m.id}>{m.name}: {m.deals} live deal(s), {fmtPaise(m.amountPaise)}</li>)}</ul>
          )}
          {can && (
            <ActionForm action={groupAction} submit="Save group" className="flex flex-wrap items-end gap-3">
              {hidden}
              <input type="hidden" name="orgId" value={u.deal.borrowerOrgId} />
              <Field label="Group name" hint="Borrowers under common control share one name; leave empty to unlink"><input name="groupName" defaultValue={u.group.group?.name ?? ""} className={inputCls} /></Field>
            </ActionForm>
          )}
        </Card>

        <Card title="Financial spread and ratios">
          {u.statements.length === 0 ? <p className="text-sm text-slate-600">No years spread yet.</p> : (
            <div className="overflow-x-auto">
              <table>
                <thead><tr><th>Line (₹)</th>{u.statements.map((st) => <th key={st.id}>{st.fiscalYear}</th>)}</tr></thead>
                <tbody>{LINE_KEYS.map((k) => <tr key={k}><td>{STANDARD_LINES[k].label}</td>{u.statements.map((st) => <td key={st.id}>{fmtPaise((st.lines as Record<string, string>)[k] ?? null)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
          {r && (
            <dl className="mt-3 grid gap-2 text-sm md:grid-cols-4" data-testid="ratios">
              <div><dt className="text-slate-500">EBITDA margin</dt><dd>{fmtNum(r.ebitdaMarginPct, "%")}</dd></div>
              <div><dt className="text-slate-500">Revenue growth</dt><dd>{fmtNum(r.revenueGrowthPct, "%")}</dd></div>
              <div><dt className="text-slate-500">Debt to EBITDA</dt><dd>{fmtNum(r.debtToEbitda, "x")}</dd></div>
              <div><dt className="text-slate-500">Interest cover</dt><dd>{fmtNum(r.interestCover, "x")}</dd></div>
              <div><dt className="text-slate-500">Current ratio</dt><dd>{fmtNum(r.currentRatio, "x")}</dd></div>
              <div><dt className="text-slate-500">Outside liabilities to net worth</dt><dd>{fmtNum(r.tolTnw, "x")}</dd></div>
              <div><dt className="text-slate-500">DSCR (existing debt)</dt><dd>{fmtNum(r.dscr, "x")}</dd></div>
              <div><dt className="text-slate-500">DSCR with this loan ({u.assumptions.proposed_rate_pct}% assumed)</dt><dd>{fmtNum(r.dscrWithProposed, "x")}</dd></div>
            </dl>
          )}
          {can && (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <ActionForm action={importAction} submit="Import statement">
                {hidden}
                <Field label="Paste the borrower's statement as CSV" hint="First column the borrower's line names, then one column per year headed FY2025, FY2024…; amounts in rupees"><textarea name="csv" rows={6} required className={inputCls} /></Field>
              </ActionForm>
              <ActionForm action={mappingAction} submit="Save mappings">
                {hidden}
                <Field label="Map the borrower's lines" hint={`One per line, like: Sales = revenue. Standard lines: ${LINE_KEYS.join(", ")}, or ignore`}><textarea name="mappings" rows={6} className={inputCls} defaultValue={u.mappings.map((m) => `${m.sourceLabel} = ${m.standardKey}`).join("\n")} /></Field>
              </ActionForm>
            </div>
          )}
          {can && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-medium">Key in or correct a year</summary>
              <ActionForm action={statementAction} submit="Save year" className="mt-2 grid gap-2 md:grid-cols-4">
                {hidden}
                <Field label="Fiscal year"><input name="fiscalYear" required placeholder="FY2025" defaultValue={latest?.fiscalYear ?? ""} className={inputCls} /></Field>
                {LINE_KEYS.map((k) => <Field key={k} label={`${STANDARD_LINES[k].label} (₹)`}><input name={k} inputMode="decimal" defaultValue={rupees((latest?.lines as Record<string, string> | undefined)?.[k])} className={inputCls} /></Field>)}
              </ActionForm>
            </details>
          )}
        </Card>

        <Card title={`Seven pillars${u.pillarAverage ? ` · average ${u.pillarAverage}` : ""}`}>
          <div className="space-y-3">
            {u.pillars.map((p) => {
              const a = u.assessments.find((x) => x.pillarKey === p.key);
              const ans = (a?.answers ?? {}) as Record<string, { answer: string; note?: string }>;
              return (
                <details key={p.key} className="rounded border border-slate-200 p-2" data-testid={`pillar-${p.key}`}>
                  <summary className="cursor-pointer text-sm font-medium">{p.name} {a ? <Badge tone={a.rating >= 4 ? "green" : a.rating >= 3 ? "blue" : "amber"}>{a.rating} of 5</Badge> : <Badge>not assessed</Badge>}</summary>
                  {can ? (
                    <ActionForm action={pillarAction} submit="Save pillar" className="mt-2 space-y-2">
                      {hidden}<input type="hidden" name="pillarKey" value={p.key} />
                      {p.questions.map((q) => (
                        <div key={q.key} className="grid gap-2 md:grid-cols-[1fr_8rem_16rem]">
                          <span className="text-sm">{q.text}</span>
                          <select name={`q_${q.key}`} aria-label={q.text} defaultValue={ans[q.key]?.answer ?? "yes"} className={inputCls}><option value="yes">Yes</option><option value="no">No</option><option value="na">Not applicable</option></select>
                          <input name={`n_${q.key}`} aria-label={`Note: ${q.text}`} placeholder="Note" defaultValue={ans[q.key]?.note ?? ""} className={inputCls} />
                        </div>
                      ))}
                      <div className="flex gap-3">
                        <Field label="Rating (1 weak to 5 strong)"><select name="rating" defaultValue={a?.rating ?? 3} className={inputCls}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></Field>
                        <Field label="Summary"><input name="note" defaultValue={a?.note ?? ""} className={`${inputCls} w-96`} /></Field>
                      </div>
                    </ActionForm>
                  ) : <p className="mt-1 text-sm">{a?.note ?? ""}</p>}
                </details>
              );
            })}
          </div>
        </Card>

        <Card title={`Collateral register${u.cover ? ` · cover at full value ${u.cover.cover}x` : ""}`}>
          {u.collaterals.length === 0 ? <p className="text-sm text-slate-600">No collateral recorded.</p> : (
            <table>
              <thead><tr><th>Security</th><th>Owner</th><th>Value</th><th>Valued</th><th>Title</th><th>Insurance</th></tr></thead>
              <tbody>{u.collaterals.map((c) => <tr key={c.id}><td>{SECURITY_TYPES[c.securityType as keyof typeof SECURITY_TYPES]} · {c.description}</td><td>{c.ownerName}</td><td>{fmtPaise(c.marketValuePaise)}</td><td>{c.valuedOn ?? "—"} ({c.valuationSource})</td><td>{c.titleStatus.replace("_", " ")}{c.encumbrance ? ` · ${c.encumbrance}` : ""}</td><td>{c.insurer ? `${c.insurer} to ${c.insuranceExpiry ?? "?"}` : "none"}</td></tr>)}</tbody>
            </table>
          )}
          {can && (
            <details className="mt-3"><summary className="cursor-pointer text-sm font-medium">Add collateral</summary>
              <ActionForm action={collateralAction} submit="Add collateral" className="mt-2 grid gap-2 md:grid-cols-3">
                {hidden}
                <Field label="Kind"><select name="securityType" className={inputCls}>{Object.entries(SECURITY_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                <Field label="Description"><input name="description" required minLength={3} className={inputCls} /></Field>
                <Field label="Owner"><input name="ownerName" required className={inputCls} /></Field>
                <Field label="Location"><input name="location" className={inputCls} /></Field>
                <Field label="Market value (₹)"><input name="marketValueRupees" required inputMode="decimal" className={inputCls} /></Field>
                <Field label="Valued on"><input name="valuedOn" type="date" className={inputCls} /></Field>
                <Field label="Existing charges"><input name="encumbrance" className={inputCls} /></Field>
                <Field label="Insurer"><input name="insurer" className={inputCls} /></Field>
                <Field label="Sum insured (₹)"><input name="sumInsuredRupees" inputMode="decimal" className={inputCls} /></Field>
                <Field label="Insurance expiry"><input name="insuranceExpiry" type="date" className={inputCls} /></Field>
              </ActionForm>
            </details>
          )}
        </Card>

        <Card title="Agencies">
          {u.assignments.length === 0 ? <p className="text-sm text-slate-600">No agency work yet.</p> : (
            <ul className="space-y-2 text-sm">
              {u.assignments.map(({ a, agency }) => {
                const f = (a.findings ?? {}) as { valuationPaise?: string | null; titleClear?: boolean | null; remarks?: string };
                return (
                  <li key={a.id} className="rounded border border-slate-200 p-2">
                    <b>{AGENCY_KINDS[a.kind as keyof typeof AGENCY_KINDS]}</b> by {agency} · <Badge tone={a.status === "accepted" ? "green" : a.status === "submitted" ? "blue" : a.status === "returned" ? "red" : "amber"}>{a.status}</Badge> · due {fmtDate(a.dueAt)}
                    {a.status !== "assigned" && f.remarks && <p>Report: {f.valuationPaise ? `value ${fmtPaise(f.valuationPaise)}; ` : ""}{f.titleClear != null ? `title ${f.titleClear ? "clear" : "has issues"}; ` : ""}{f.remarks} {a.reportAttachmentId && <a className="text-blue-700 underline" href={`/api/attachments/${a.reportAttachmentId}`}>Open the report</a>}</p>}
                    {canAssign && a.status === "submitted" && (
                      <div className="mt-1 flex flex-wrap gap-2">
                        <ActionForm action={decideAgencyAction} submit="Accept report">{hidden}<input type="hidden" name="assignmentId" value={a.id} /><input type="hidden" name="decision" value="accept" /></ActionForm>
                        <ActionForm action={decideAgencyAction} submit="Send back" submitClassName={btnSecondaryCls} className="flex gap-2">{hidden}<input type="hidden" name="assignmentId" value={a.id} /><input type="hidden" name="decision" value="return" /><input name="note" required minLength={5} placeholder="What to fix" aria-label="What to fix" className={inputCls} /></ActionForm>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {canAssign && u.agencies.length > 0 && (
            <details className="mt-3"><summary className="cursor-pointer text-sm font-medium">Give work to an agency</summary>
              <ActionForm action={assignAgencyAction} submit="Send to agency" className="mt-2 grid gap-2 md:grid-cols-3">
                {hidden}
                <Field label="Agency"><select name="agencyOrgId" className={inputCls}>{u.agencies.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
                <Field label="Work"><select name="kind" className={inputCls}>{Object.entries(AGENCY_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                <Field label="Collateral"><select name="collateralId" className={inputCls}><option value="">None</option>{u.collaterals.map((c) => <option key={c.id} value={c.id}>{c.description}</option>)}</select></Field>
                <Field label="Instructions"><input name="instructions" required minLength={10} className={inputCls} /></Field>
                <Field label="Days to deliver"><input name="dueDays" type="number" min={1} max={60} defaultValue={7} className={inputCls} /></Field>
              </ActionForm>
            </details>
          )}
        </Card>

        <Card title="Field visits">
          {u.visits.length === 0 ? <p className="text-sm text-slate-600">No visits yet.</p> : (
            <ul className="space-y-1 text-sm">{u.visits.map((v) => <li key={v.id}>{v.visitedOn}: {v.observations} {v.latitude != null ? `(at ${v.latitude.toFixed(4)}, ${v.longitude!.toFixed(4)})` : "(no location)"} · {(v.photoIds as string[]).length} photo(s)</li>)}</ul>
          )}
          {can && <details className="mt-3"><summary className="cursor-pointer text-sm font-medium">Record a visit</summary><div className="mt-2"><VisitForm action={visitAction} dealId={id} checklist={VISIT_CHECKLIST} /></div></details>}
        </Card>

        <Card title="Red flags">
          {can && <ActionForm action={fraudAction} submit="Run red-flag checks" submitClassName={btnSecondaryCls}>{hidden}</ActionForm>}
          {u.flags.length === 0 ? <p className="mt-2 text-sm text-slate-600">None found.</p> : (
            <ul className="mt-2 space-y-2 text-sm">
              {u.flags.map((f) => (
                <li key={f.id}><Badge tone={f.status === "cleared" ? "slate" : f.severity === "high" ? "red" : "amber"}>{f.status === "cleared" ? "cleared" : f.severity}</Badge> {f.title}{f.clearNote ? ` · cleared: ${f.clearNote}` : ""}
                  {canClear && f.status === "open" && <ActionForm action={clearFlagAction} submit="Clear" submitClassName={btnSecondaryCls} className="mt-1 flex gap-2">{hidden}<input type="hidden" name="flagId" value={f.id} /><input name="note" required minLength={10} placeholder="Why it can be cleared" aria-label="Why it can be cleared" className={`${inputCls} w-96`} /></ActionForm>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Scorecards">
          {can && <ActionForm action={scoreAction} submit="Run scorecards" submitClassName={btnSecondaryCls}>{hidden}</ActionForm>}
          {u.scores.length === 0 ? <p className="mt-2 text-sm text-slate-600">Not scored yet.</p> : (
            <div className="mt-2 grid gap-3 md:grid-cols-2">
              {u.scores.map((sc) => (
                <div key={sc.id} className="rounded border border-slate-200 p-2 text-sm" data-testid={`score-${sc.role}`}>
                  <p className="font-medium">{sc.role === "champion" ? "Champion (used for decisions)" : "Challenger (comparison only)"}: {sc.total} points, grade {sc.grade}</p>
                  <p className="text-xs text-slate-500">{sc.scorecard_key}, configuration version {sc.config_version_no ?? "default"}, {fmtDate(sc.computed_at)}</p>
                  <ul className="mt-1">{(sc.breakdown as { metric: keyof typeof METRICS; value: number | null; points: number; note: string | null }[]).map((b) => <li key={b.metric}>{METRICS[b.metric]}: {b.value ?? "missing"} → {b.points}</li>)}</ul>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Lender gap analysis">
          {can && <ActionForm action={gapAction} submit="Run gap analysis" submitClassName={btnSecondaryCls}>{hidden}</ActionForm>}
          {u.gaps.length === 0 ? <p className="mt-2 text-sm text-slate-600">Not run yet.</p> : (
            <table className="mt-2">
              <thead><tr><th>Lender</th><th>Result</th><th>Security cover</th><th>What stands in the way</th></tr></thead>
              <tbody>
                {u.gaps.map((g) => (
                  <tr key={g.id}>
                    <td>{g.lender_name} (profile v{g.version_no})</td>
                    <td><Badge tone={g.result === "eligible" ? "green" : g.result === "hard_fail" ? "red" : "amber"}>{g.result === "eligible" ? "Fits" : g.result === "hard_fail" ? "Ruled out" : "Gaps to close"}</Badge></td>
                    <td>{g.security_cover ?? "—"}</td>
                    <td>{[...g.hard_fails, ...g.soft_gaps].map((x) => x.text).join("; ") || "Nothing"}</td>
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
