# Incident response

For anything that threatens borrower or lender data, money flows, or the audit trail: a suspected
breach, data shown to the wrong organisation, a failed audit chain check, a payout to the wrong
account, a vendor outage that stops deals, or the site being down.

## Severity
| Level | Examples | First response |
|---|---|---|
| SEV-1 | Data seen by the wrong organisation; credentials leaked; audit chain broken; money sent wrongly | Within 30 minutes, any hour |
| SEV-2 | Site down; sign-in broken for a user group; a daily control job failing | Within 2 hours in business hours |
| SEV-3 | One screen broken; a slow page; a single vendor call failing with a working fallback | Next business day |

## Roles
- **Incident lead**: platform admin on call. Owns the timeline and decisions.
- **Risk and compliance**: decides on notifications (borrowers, lenders, CERT-In, regulators, the data protection authority) and keeps the exception open until closed.
- **Communications**: the head of credit or the founder speaks to lenders and borrowers; nobody else does.

## Steps
1. **Open an exception** in the controls hub (Admin → Exceptions) with severity critical, so the record, owner and ageing exist from the first minute. Note the time you learned of it.
2. **Contain.**
   - Suspected account takeover: Admin → Users → the user → Sign out everywhere, then Deactivate.
   - A lender seeing what it should not: Admin → Organisations → suspend the lender (every deal room grant stops at once, enforced by the database).
   - Leaked secret: follow [key rotation](key-rotation.md) for that secret now; do not wait for the investigation.
   - Bad deploy: in Vercel, Deployments → the last good deployment → Promote to production. Database migrations only add, so the previous build runs against the newer schema.
   - Stop scheduled jobs if they are making it worse: remove `CRON_SECRET` in Vercel (the cron call is then refused).
3. **Preserve evidence.** Export the audit log for the period (Admin → Audit → Export), verify the chain (Admin → Audit → Verify), and save Vercel function logs and the Neon project's history before anything rolls over. Do not delete or edit records.
4. **Investigate** from the audit log (who, what, when, from which address, request id) and the structured logs (search by request id).
5. **Notify.** Risk and compliance decides. CERT-In requires reporting certain cyber incidents within 6 hours of noticing them; the DPDP Act requires notifying the Data Protection Board and affected people of a personal data breach. Contractual notice to lenders follows their agreements.
6. **Recover** and confirm: audit chain verifies, the affected control's next run passes, the exception's evidence is attached.
7. **Review** within 5 business days: timeline, cause, what failed to detect it sooner, actions with owners. Record it as the exception's closing note and add any new control to the register.

## Contacts to fill in before real data
Platform admin on call, risk and compliance lead, Vercel and Neon account owners, legal counsel, CERT-In reporting address. Keep them outside the platform as well, in case the platform is down.
