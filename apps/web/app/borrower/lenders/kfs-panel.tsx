import type { KfsFigures } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { fmtDate } from "@/components/ui";
import { acknowledgeKfsAction } from "./actions";

const rupees = (paise: string) => `₹${(Number(BigInt(paise)) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;

type Body = KfsFigures & { coolingOff: string; penalCharges: string; recovery: string; assumptions: string; serviceProvider: string; grievanceOfficer: { name: string; email: string; escalation: string } };

/** Key fact statement shown with the term sheet when the arranger acts as lending service provider. */
export function KfsPanel({ kfs, canAck }: { kfs: { id: string; body: unknown; acknowledgedAt: Date | null }; canAck: boolean }) {
  const b = kfs.body as Body;
  return (
    <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3">
      <h4 className="font-semibold">Key fact statement</h4>
      <p className="mt-1">All-in annual rate (APR): <strong>{pct(b.facility.aprBps)}</strong>. You receive {rupees(b.facility.netDisbursedPaise)} of {rupees(b.facility.principalPaise)} after the arranger&apos;s fee and GST of {rupees(b.facility.feesPaise)}, and repay {rupees(b.facility.totalRepayablePaise)} in all.</p>
      <table className="mt-2 text-xs">
        <thead><tr><th>Lender</th><th>Amount</th><th>Rate</th><th>Months</th><th>Monthly instalment</th><th>Fees</th><th>APR</th></tr></thead>
        <tbody>
          {b.lines.map((l) => (
            <tr key={l.lender}><td>{l.lender}</td><td>{rupees(l.principalPaise)}</td><td>{pct(l.rateBps)}</td><td>{l.tenorMonths}</td><td>{rupees(l.instalmentPaise)}</td><td>{rupees(l.feesPaise)}</td><td>{pct(l.aprBps)}</td></tr>
          ))}
        </tbody>
      </table>
      <ul className="mt-2 list-disc pl-5 text-xs">
        <li>{b.coolingOff}</li>
        <li>Penal charges: {b.penalCharges}</li>
        <li>Recovery: {b.recovery}</li>
        <li>{b.serviceProvider}</li>
        <li>Complaints: {b.grievanceOfficer.name}, {b.grievanceOfficer.email}. {b.grievanceOfficer.escalation}</li>
        <li>{b.assumptions}</li>
      </ul>
      {kfs.acknowledgedAt ? (
        <p className="mt-2 text-xs">Acknowledged on {fmtDate(kfs.acknowledgedAt)}.</p>
      ) : (
        canAck && (
          <ActionForm action={acknowledgeKfsAction} submit="I have read the key fact statement" className="mt-2">
            <input type="hidden" name="kfsId" value={kfs.id} />
          </ActionForm>
        )
      )}
    </div>
  );
}
