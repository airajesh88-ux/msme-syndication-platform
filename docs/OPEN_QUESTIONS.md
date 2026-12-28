# Open questions and proof-of-concept defaults

SPEC section 14 lists six decisions needed before a real launch. None blocks M0 to M2. The proof of concept uses these defaults until each is decided.

| # | Decision | PoC default used | Blocks |
|---|---|---|---|
| 1 | Legal opinion: arranger or Lending Service Provider | Build assumes arranger; no lending flows yet | M4 onward (borrower-facing disclosures) |
| 2 | Account Aggregator route | Mock adapter only | M7, M14 |
| 3 | Postgres with an India region, or synthetic data only | Synthetic data only; any Postgres (Neon via Vercel Marketplace suggested) | Real data |
| 4 | Staff identity provider: Google Workspace or Microsoft Entra | Email, password and a required second factor; OIDC single sign-on is built and switches on when STAFF_OIDC_* variables are set | Nothing |
| 5 | Vendor shortlist (KYC, bureau, GST, bank statements, e-sign, penny-drop, messaging) | Mock adapters; emails and texts go to a synthetic outbox | M5 to M11 live adapters |
| 6 | Record retention periods | Not enforced yet (admin screen in a later milestone) | Data retention screen |

## Deviations from the spec, with reasons
- **Organisations and roles live in the platform's own tables, not Better Auth's organization plugin.** The plugin lets organisation admins add members directly, which would bypass maker and checker on privileged roles. See docs/adr/0001-identity-and-roles.md.
- **Better Auth admin plugin not used.** It includes impersonation, which the spec forbids. Admin functions (deactivate, force sign-out, reset second factor) are implemented in `packages/core/src/admin/users.ts` with step-up and audit.
- **Scheduled jobs use Vercel Cron, not Inngest** (M3 asks for Inngest). Inngest needs its own account and keys, which the owner would set up. Vercel's free plan runs cron once a day, so one daily call runs the audit chain check, the deadline check, exception ageing and the KRI reading, and the deadline check also runs on page loads (Deals, Tasks) at most every 15 minutes. The job functions take no trigger-specific input, so Inngest can call them unchanged.
- **"The owner's manager" is a role, not a person** (SPEC 6.1). There is no reporting line in the data yet, so a missed deadline escalates to the role set in `workflow.sla_escalation` (for example an RM's task goes to the credit head). A reporting line per user can replace this later.
- **Exception due dates by severity** are a PoC default: critical 1 day, high 3, medium 7, low 14.
- **The credit decision is the move itself.** The "In approval" stage has a review task that does not block, because the person who decides depends on the amount (delegated limits), not on who holds the task.
- **E-sign is a test signature until a vendor is chosen** (decision 5). Mandate letters and referral agreements record the signer's typed name, time, network address and the document's SHA-256, and refuse a letter whose text changed. Letters are generated as text; PDF output arrives with the document service (M5).
- **A lead converts into a new borrower organisation without a platform admin.** Relationship managers create the borrower as part of conversion (logged), then invite its admin. Platform admins still create every other kind of organisation.
- **Files are stored in Postgres for now**, behind the same storage interface as Vercel Blob or S3, write-once (no update grant and a trigger refusing changes), with the fingerprint re-checked on every read. Vercel Blob needs a store and a token that the owner would create; the free Neon database holds 0.5 GB, so uploads are capped at 4 MB. Switching to Blob or S3 is a configuration change.
- **Virus scanning uses a test scanner** that recognises the standard EICAR test file. A ClamAV service or a cloud scanner plugs into the same interface.
- **KYC, KYB, GST and bureau checks use test adapters** (decision 5). They work only on synthetic PANs and GSTINs.
- **Promoter and director KYC runs on the company's identity-check consent**, with the admin confirming that those people agreed; a personal bureau check needs the person's own consent, given while signed in. The legal opinion (decision 1) should confirm this split.
- **Lender entity and signatory checks run on the lender's onboarding**, not on a consent record: the lender is a business counterparty giving its own details. Counsel should confirm (decision 1).
- **Lender agreement terms are placeholders**: 0.50% fee from lenders where their policy allows it, 24 months' non-circumvention, both in Configuration. The real agreement needs a lawyer.
- **Deal room grants exist from M6** so the "no signed agreement, no deals" rule is enforced now; the NDA, teaser and grant screens arrive in M10.
- **Lender profile checkers** are the structuring lead and risk and compliance. Change this in the role matrix if a different checker is wanted.
- **Bank statement reading uses CSV files.** Reading PDF statements with AI extraction needs an Anthropic API key, which is a paid account the owner would set up; until then a PDF statement creates a task for an analyst to key in the monthly totals.
- **MCA and litigation searches run under the borrower's identity-check consent.** Counsel should confirm whether public-record searches need a consent of their own.
- **The Account Aggregator is a test version** until the route is chosen (decision 2).
- **Cross-check tolerances are placeholders** (bank credits 75% to 143% of GST sales, statements within 5%, audited revenue within 2% of filings), in Configuration under Data.
- **Scorecard bands and grades are placeholders** for the credit policy owner to set (decision 3). Change them in Configuration, Credit policy; a change needs a checker and every score records the version it used.
- **DSCR with the proposed loan assumes a level yearly repayment and 11% interest on the full amount in year one**, also in Configuration. A full repayment schedule arrives with the memo in M9.
- **Tax deducted at source on referral fees is set at 2% in Configuration** as a placeholder. Confirm the rate and section with your tax adviser before any real payout; it is one configuration change with maker and checker.
- **The penny drop is a test adapter** (accounts ending 0000 return another name; ending 9999 cannot be reached). A real penny-drop provider replaces it behind the same interface.
- **The reconciliation runs daily with the other jobs**, more often than the weekly cycle in the plan. Breaks that no longer occur close by themselves; others need a person with a note.
- **The fee invoice is a text record, not a GST e-invoice.** Registering invoices with the GST portal (IRN and QR code) needs a GSP account in Phase 2.
- **The memo is assembled from a template, not written by Claude.** SPEC 6.3 drafts the memo with Claude from the verified figures; that needs an Anthropic API key on a paid account, which only the owner can set up. The figures, the number check and the versioning are in place, so a drafting step can be added behind the same check once a key exists.
- **Borrower files in the deal room are logged but not stamped.** The information memorandum the platform generates carries a per-lender watermark on every page; uploaded borrower files are served as they are, with each download logged and the file's fingerprint recorded. Stamping arbitrary PDFs needs a PDF library and is planned with the document service upgrade.
- **Matching weights are fixed in code** (pricing 30, debt service 25, security 20, ticket 15, appetite 10). They can move to Configuration once there is lender feedback to tune them against.
- **NDA and term sheet acceptance use the same test signature as mandate letters** (name, time, address, fingerprint). A real e-sign provider replaces it in Phase 2.
- **Credit memo numbers are checked against the deal's figures**: tokens are filled from the data, and a hand-typed number must equal a figure (small counts and years are allowed). Narrative claims without numbers are not checked; the approver reads them. A lender-specific memo template beyond section order (for example a bank's own headings) waits for a real lender's format.
- **Committee rules in the PoC are a fixed quorum and a number of approvals**, set in Configuration (2 and 2). Rules such as "the chair must vote" or weighted votes can be added when the committee charter is agreed.
- **The approved memo PDF is a plain text layout** written by the platform, kept write-once with its fingerprint. A designed template, digital signatures on the PDF and a full repayment schedule are for Phase 2.
- **Field visit photos keep the location and time the phone reports**; the platform does not check them against the plant's address. A geofence check can be added once plant locations are recorded.
- **Lender loops and re-matching wait for the deal room (M10).** In M3, lender and agency tasks are added to a deal by staff; lender drop-out ends the deal as "Dropped by lenders" rather than re-matching.
- **Covenants are tested on quarterly figures the borrower types in.** Annualised debt to EBITDA uses the quarter's EBITDA times four. Tests on audited annual accounts, stock statements and drawing power wait for Phase 2, as do covenant waivers with lender consent.
- **Sanctions and PEP screening uses test lists.** A licensed list provider (decision 5) replaces them; until then a name with "Sanctioned", "Minister" or "PEP" produces a possible match so the review flow can be tried.
- **The complaints time limit (30 days) and escalation period (7 days)** are placeholders in Configuration until the grievance policy and any regulatory timeline are agreed.
- **Outside penetration test** needs a CERT-In empanelled vendor chosen and paid for by the owner; findings and fixes are the last open Phase 1 gate item.
- **Restore targets** are proposed as at most 24 hours of lost data and 1 hour to restore; confirm them, and the Neon plan's restore window, before real data.
- **Document retention** is set to 8 years in the Terraform as a placeholder for the record-keeping policy.
- **Sentry and OpenTelemetry are optional** until accounts exist; errors go to structured JSON logs.
- **Mobile one-time codes** need a DLT-registered SMS provider, so borrowers use email codes in the PoC. Mobile numbers will be stored encrypted (FieldCrypto is in place).
- **Upstash Redis not used yet.** Rate limits use Better Auth's database storage, so no extra account is needed for the PoC.

## Hosting region (23 Dec 2026)
The Neon database was created in Washington, D.C. (iad1), so the app's functions now run in iad1 as
well. With the app in Mumbai and the database in Washington, every database call crossed the world
and a page took seconds. Before any real borrower or lender data, move both the database and the
functions to an India region together (decision 3).

## Onboarding redesign (25 Dec 2026)
- **Self sign-up invites real people's details.** The live app still runs as a synthetic-data proof of concept, with its database in Washington. Profiles created through sign-up are marked as not synthetic. Before announcing sign-up, decide whether to keep the auth.self_signup flag off in production until the India region move and the privacy notice are final.
- **Real email needs a provider account or a mailbox.** EMAIL_PROVIDER=smtp sends from an existing mailbox (Gmail with an app password: smtp.gmail.com, 465; Gmail allows about 500 recipients a day and messages come from that address). Or set EMAIL_PROVIDER (brevo or resend), EMAIL_API_KEY and EMAIL_FROM. Brevo sends from one verified sender address and needs no domain; Resend needs a verified domain. Without these, every email (codes, invitations, approvals) stays in the admin outbox. In-app notices to staff and organisations (notifyRole, notifyOrg) still go to the outbox only; relaying them by email is a follow-up.
- **Bot protection** is a hidden trap field plus limits (3 codes an hour per email, 10 an hour per network address). A CAPTCHA such as Cloudflare Turnstile needs an account; add it if sign-up attracts automated abuse.
- **Who reviews sign-ups:** relationship managers, the head of sales, platform admins and risk and compliance (permission signup.review). The second check on a borrower or lender approval needs user.role.approve (platform admin or risk and compliance) and a different person.
- **A passkey counts as the second factor for the session it is created in** (the device must check its owner when it is made), as a freshly confirmed authenticator code already does, so people are not asked twice in a row.

## C-level approvals (28 Dec 2026)
- **What changed:** a C-level executive (role c_level_executive, permission signup.approve_sole) may approve a borrower or lender self sign-up alone. This replaces maker and checker (SPEC 5.6) for that one decision. Compensating controls: a fresh second factor for every approval; the approver cannot approve their own sign-up; the audit log records signup.sole_approved with the reason, the approver's roles and the control it replaces; risk and compliance get a notice at once (outbox, like other staff notices) for review after the event. A sign-up already waiting for its second check is settled by the C-level approval and its request is closed with that note. Everyone else still needs a second person.
- **Who may create a C-level account (safer option chosen):** only an existing C-level executive (permission executive.appoint, with step-up) may propose one; while nobody holds the role, a platform admin may propose the first. Every appointment is a change request that a different person with user.role.approve (platform admin or risk and compliance) approves. Nobody can propose themselves, and the ordinary invite and role screens refuse the role. Removing the role applies at once. Open question for the owner: whether the second approver of an appointment should also have to be a C-level executive or the board, once there are two.
- **Demo account:** ceo@arranger.example.test is seeded like the other synthetic staff (same SEED_PASSWORD). On a fresh database it exists from the first deploy, so the bootstrap path (platform admin proposes the first) applies only to installations without the demo seed.
