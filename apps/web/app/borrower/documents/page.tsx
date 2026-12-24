import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermissionInActiveOrg } from "@msme/authz";
import { borrowerDeals, dealDocuments, STATE_LABELS, type DealState } from "@msme/core";
import { AppShell } from "@/components/app-shell";
import { Alert, Badge, Card, fmtDate } from "@/components/ui";
import { UploadForm } from "@/components/upload-form";
import { requireSession } from "@/lib/session";
import { uploadAction } from "../actions";
import { docStatus } from "./status";

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<{ deal?: string }> }) {
  const s = await requireSession();
  if (s.principal.activeOrgType !== "borrower" || !hasPermissionInActiveOrg(s.principal, "document.upload")) notFound();
  const deals = await borrowerDeals(s.ctx);
  const { deal: chosen } = await searchParams;
  const deal = deals.find((d) => d.id === chosen) ?? deals[0];
  const status = deal ? await dealDocuments(s.ctx, deal.id) : null;
  return (
    <AppShell s={s}>
      <div className="space-y-4">
        <h1>Documents</h1>
        <p className="text-sm text-slate-600">Upload PDF, PNG, JPG, CSV or XLSX files up to 4 MB. Each file is scanned for viruses before anyone can open it, and a new upload keeps earlier versions. Synthetic documents only in this proof of concept.</p>
        {deals.length === 0 && <Card><p className="text-sm text-slate-600">You have no deals yet.</p></Card>}
        {deals.length > 1 && (
          <p className="text-sm">{deals.map((d) => <Link key={d.id} href={`/borrower/documents?deal=${d.id}`} className={`mr-3 ${d.id === deal?.id ? "font-semibold" : "text-blue-700 underline"}`}>{d.code} {d.name}</Link>)}</p>
        )}
        {deal && status && (
          <Card title={`${deal.code} · ${deal.name} · ${deal.loanType}`} actions={<Badge tone="blue">{STATE_LABELS[deal.state as DealState] ?? deal.state}</Badge>}>
            {status.complete ? <Alert tone="success">Every required document is accepted.</Alert> : <p className="mb-2 text-sm">{status.missing.length} required document(s) still to upload or be accepted.</p>}
            <ul className="space-y-3" data-testid="checklist">
              {status.rows.map((r) => {
                const st = docStatus(r);
                return (
                  <li key={r.item.key} className="rounded border border-slate-200 p-3" data-testid={`item-${r.item.key}`}>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <strong>{r.item.title}</strong>
                      {!r.item.required && <span className="text-xs text-slate-500">(optional)</span>}
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    {r.doc?.reviewStatus === "rejected" && r.doc.reviewNote && <p className="mt-1 text-sm text-red-800">Our team asked: {r.doc.reviewNote}</p>}
                    {r.current && <p className="mt-1 text-xs text-slate-500">Version {r.current.docVersion}: {r.current.filename}, uploaded {fmtDate(r.current.uploadedAt)}{r.current.scanStatus === "clean" && <> · <a className="text-blue-700 underline" href={`/api/documents/${r.current.id}`}>open</a></>}</p>}
                    {!r.done && <div className="mt-2"><UploadForm action={uploadAction} hidden={{ dealId: deal.id, requirementKey: r.item.key }} label={r.current ? "Upload a new version" : "Upload"} /></div>}
                  </li>
                );
              })}
            </ul>
            <h3 className="mt-4 text-sm font-semibold">Anything else</h3>
            {status.extra.map((e) => <p key={e.doc.id} className="text-xs text-slate-600">{e.doc.title} ({e.doc.category})</p>)}
            <div className="mt-2"><UploadForm action={uploadAction} hidden={{ dealId: deal.id }} label="Upload another document" /></div>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
