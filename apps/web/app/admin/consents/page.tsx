import { CONSENT_PURPOSES, consentRegister, type ConsentPurpose } from "@msme/core";
import { Badge, Card, fmtDate } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";

export default async function ConsentRegisterPage() {
  const s = await requireSection("consents");
  const rows = await consentRegister(s.ctx);
  return (
    <>
      <h1>Consent register</h1>
      <p className="text-sm text-slate-600">Every consent a borrower or person has given, with its expiry, withdrawal and how many data pulls used it. A data pull cannot run without a current consent; the database checks this too.</p>
      <Card>
        {rows.length === 0 ? <p className="text-sm text-slate-600">No consents yet.</p> : (
          <table>
            <thead><tr><th>Borrower</th><th>Purpose</th><th>Given</th><th>Expires</th><th>Status</th><th>Uses</th></tr></thead>
            <tbody>
              {rows.map(({ c, org, person, givenBy, uses }) => (
                <tr key={c.id}>
                  <td>{org}{person && <div className="text-xs text-slate-500">for {person}</div>}</td>
                  <td>{CONSENT_PURPOSES[c.purpose as ConsentPurpose]?.label ?? c.purpose}</td>
                  <td className="text-xs">{fmtDate(c.givenAt)}<div>by {givenBy}</div></td>
                  <td className="text-xs">{fmtDate(c.expiresAt)}</td>
                  <td><Badge tone={c.status === "active" ? "green" : c.status === "expired" ? "amber" : "slate"}>{c.status}</Badge>{c.withdrawnAt && <div className="text-xs text-slate-500">{fmtDate(c.withdrawnAt)}</div>}</td>
                  <td>{uses}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
