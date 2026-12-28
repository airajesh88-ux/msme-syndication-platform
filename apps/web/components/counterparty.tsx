import { Fragment } from "react";
import type { AgreementRow, Contact } from "@msme/core";
import { Badge, Card, fmtDate } from "@/components/ui";

const agreementTone = (s: string) => (["signed", "accepted", "acknowledged", "active"].includes(s) ? "green" : ["superseded", "cancelled", "withdrawn", "expired"].includes(s) ? "slate" : "amber");
const statusLabel = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

/** Every agreement, with its full text one click away. */
export function AgreementsCard({ agreements, empty = "No agreements yet." }: { agreements: AgreementRow[]; empty?: string }) {
  return (
    <Card title={`Agreements (${agreements.length})`}>
      {agreements.length === 0 ? (
        <p className="text-sm text-slate-600">{empty}</p>
      ) : (
        <table>
          <thead>
            <tr><th>Agreement</th><th>Version</th><th>Status</th><th>Sent</th><th>Signed or accepted</th><th>Text</th></tr>
          </thead>
          <tbody>
            {agreements.map((a, i) => (
              <tr key={`${a.kind}-${a.title}-${a.version ?? i}-${i}`}>
                <td><span className="text-xs text-slate-500">{a.kind}</span><br />{a.title}</td>
                <td>{a.version ?? "—"}</td>
                <td><Badge tone={agreementTone(a.status)}>{statusLabel(a.status)}</Badge></td>
                <td>{fmtDate(a.sentAt)}</td>
                <td>{a.signedAt ? <>{fmtDate(a.signedAt)}{a.signedName ? <><br /><span className="text-xs text-slate-500">by {a.signedName}</span></> : null}</> : "—"}</td>
                <td>
                  {a.body ? (
                    <details>
                      <summary className="cursor-pointer text-blue-800 underline">Read</summary>
                      <pre className="mt-2 max-h-96 max-w-xl overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs">{a.body}</pre>
                      {a.sha256 && <p className="mt-1 break-all text-[10px] text-slate-400">SHA-256 {a.sha256}</p>}
                    </details>
                  ) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

const contactKind: Record<Contact["kind"], string> = { user: "Has a login", invited: "Invited", signatory: "Signatory", person: "Company person", lead: "Lead contact" };

/** Everyone we deal with at the organisation. */
export function ContactsCard({ contacts, extra }: { contacts: Contact[]; extra?: React.ReactNode }) {
  return (
    <Card title={`Contacts (${contacts.length})`}>
      {contacts.length === 0 ? (
        <p className="text-sm text-slate-600">No contacts yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Name</th><th>Email</th><th>Role</th><th>Type</th><th>Status</th><th>Since</th></tr>
          </thead>
          <tbody>
            {contacts.map((c, i) => (
              <tr key={`${c.kind}-${c.email ?? c.name}-${i}`}>
                <td>{c.name}{c.note ? <><br /><span className="text-xs text-slate-500">{c.note}</span></> : null}</td>
                <td>{c.email ? <a href={`mailto:${c.email}`} className="text-blue-800 underline">{c.email}</a> : "—"}</td>
                <td>{c.role}</td>
                <td><Badge>{contactKind[c.kind]}</Badge></td>
                <td>{c.status}</td>
                <td>{fmtDate(c.since)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {extra}
    </Card>
  );
}

/** A two-column list of facts. */
export function Facts({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[14rem_1fr]">
      {items.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-slate-500">{k}</dt>
          <dd>{v ?? "—"}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** How the organisation joined, when it came through a self sign-up. */
export function signupFacts(signup: { submittedAt: Date | null; decidedAt: Date | null; contactName: string; email: string } | null): [string, React.ReactNode][] {
  if (!signup) return [["Joined through", "Onboarded by staff"]];
  return [
    ["Joined through", "Self sign-up"],
    ["Signed up by", `${signup.contactName} (${signup.email})`],
    ["Sent for review", fmtDate(signup.submittedAt)],
    ["Approved", fmtDate(signup.decidedAt)],
  ];
}
