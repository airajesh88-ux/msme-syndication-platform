# Role-based review of the syndication platform (PoC)

24 December 2026. Reviewed against `docs/SPEC.md`, `docs/POC_EXIT.md`, `docs/OPEN_QUESTIONS.md`,
`docs/TEST_ACCOUNTS.md` and the code on `main` (commit 0e5b6af). Synthetic data only.

Each role below looks at the application from its own seat: what it needs the platform to do, and
where the platform falls short. Gap IDs (for example `CEO-1`) are referenced by the ranked list in
[ENHANCEMENTS.md](ENHANCEMENTS.md) and by the role test suites in `packages/auth/test/roles/`.
A test marked as a known gap is written for the behaviour the role wants; it is expected to fail
today and will flag when the gap is closed (see [TEST_REPORT.md](TEST_REPORT.md)).

Severity: **Blocker** (before any real borrower or lender data), **High** (before a first live deal),
**Medium** (within Phase 2), **Low** (nice to have).

---

## 0. Cross-cutting: six of the eleven roles have no account type

The role catalogue (`packages/authz/src/catalog.ts`) has working roles for credit, structuring,
portfolio, finance, risk and compliance, admin, support, auditor, lenders, borrowers, partners and
agencies. It has no role for the CEO or COO (a management view of MIS and KRIs without operational
rights or the full audit log), the head of operations (a team manager who can reassign work), the
head of sales (sees every RM's pipeline), legal counsel (owns agreement templates, sees signed
documents, places legal holds), or an inspector from a regulator (time-limited read-only access).
Today each of them would have to borrow a role built for someone else, usually auditor (which also
opens the whole audit log) or platform admin (which can change users).

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| X-1 | Add management and oversight roles: `executive` (MIS, KRIs, exceptions, read-only), `operations_head` (task reassignment, workload), `sales_head` (all leads and pipelines, partner management), `legal_counsel` (templates, signed documents, legal holds), `inspector` (read-only, time-limited, every access logged). Each change goes through the existing role-matrix maker and checker. | Role catalogue | High |

The testers for those roles use the closest existing account and say which one in their suite.

---

## 1. CEO

Cares about: fee revenue and pipeline, conversion, how fast deals close, reputation risk, whether
the platform can scale without adding headcount at the same rate.

Works today: MIS shows pipeline by stage, conversion, fees invoiced and received, time in stage and
portfolio quality; KRI dashboard; every credit decision has a named approver.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| CEO-1 | No revenue forecast: the MIS shows fees invoiced and received but not the expected fee from deals in the pipeline (amount × fee rate × stage probability). | `misView` returns pipeline counts and amounts, invoiced and received fees only | Medium |
| CEO-2 | No board pack: nothing exports a dated summary (pipeline, fees, portfolio, KRIs, open exceptions, incidents) for the board. | SPEC module 16 lists "board pack"; no export exists | Medium |
| CEO-3 | No view by channel: fees and conversion are not split by source (direct RM, each referral partner), so the cost of each channel is invisible. | Leads record `source` and `partnerId`; MIS does not group by them | Medium |
| CEO-4 | No lender concentration view: what share of fees and placements depends on one lender. | MIS has no lender breakdown | Low |
| CEO-5 | Launch dependencies are open and outside the code: legal opinion on arranger vs LSP status, India hosting, live vendors, penetration test. Until they close, no real deal can run. | OPEN_QUESTIONS decisions 1, 3, 5; POC_EXIT | Blocker |

## 2. COO

Cares about: the daily machine running on time, SLAs, controls that run without people remembering
them, the cost of running.

Works today: stage tasks with SLA timers; escalation to a role; exceptions with ageing; KRIs;
daily job runner with retry; reconciliation REC-01 to REC-03.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| COO-1 | Daily control jobs do not run by themselves on production: `CRON_SECRET` is not set, so the audit-chain check, deadline check, exception ageing, KRIs, reconciliation and monitoring only run when someone opens Deals or Tasks, or presses Run in Admin → Jobs. | POC_EXIT "Stand-ins"; `/api/cron/daily` returns 401 without the secret | High |
| COO-2 | Escalation goes to a role, not a person's manager, so an escalated task lands in a shared list nobody owns. | OPEN_QUESTIONS deviation "The owner's manager is a role" | Medium |
| COO-3 | No operations dashboard of SLA performance by stage and team (on-time %, average days late); KRIs count breaches but not trends by stage. | `computeKris` | Medium |
| COO-4 | Vercel free plan runs cron once a day, so a 4-hour SLA can be breached for up to a day before anyone is told. | OPEN_QUESTIONS deviation on Vercel Cron | Medium |
| COO-5 | No business continuity plan beyond the restore runbook: who runs deals by hand if the platform is down for a day. | docs/runbooks has incident, restore, break-glass, key rotation only | Low |

## 3. Head of Operations

Cares about: queues, who is working what, handing work over when someone is away, clean data.

Works today: task inbox per role, claim and release, staff can add tasks, deadline escalation.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| OPS-1 | A manager cannot reassign a task to a named person, or move all of one person's tasks to another (leave, exit). Tasks can only be claimed or released by the holder. | `workflow/tasks.ts` has claim, release, complete, add; no reassign | High |
| OPS-2 | A deal's relationship manager cannot be changed. The originating RM stays the owner for good. | `deals.created_by` is the originator; no service changes it | High |
| OPS-3 | No workload view: open tasks per person and per role, and their ages. | Task inbox shows the user's own and role tasks only | Medium |
| OPS-4 | Duplicate leads are not caught: the same company can be entered by two RMs, or referred by two partners, which leads to double work and partner fee disputes. | `createLead` and `referLead` have no duplicate check (only conversion checks the borrower name) | High |
| OPS-5 | Document reminders to borrowers are not chased automatically on a schedule (depends on COO-1). | Reminders exist; the job only runs when the daily run happens | Medium |

## 4. Head of Technology

Cares about: security, reliability, the path off the PoC hosting, the ability to change safely.

Works today: monorepo with CI (lint, types, 188 tests, Playwright, restore drill, Phase 1 gate,
secret scan, dependency audit, Terraform validate, Docker build); RLS on tenant tables; field
encryption and key rotation; hash-chained audit log; security headers.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| TECH-1 | Hosting is in Washington, D.C. (Vercel iad1 and Neon); data and functions must move to India together before real data. | OPEN_QUESTIONS "Hosting region"; `apps/web/vercel.json` regions iad1 | Blocker |
| TECH-2 | `main` is not protected: on a free private repository GitHub cannot enforce reviews or required checks, and every push to `main` deploys to production straight away. | GitHub branch protection API returns "Upgrade to GitHub Pro"; Vercel deploys on push | High |
| TECH-3 | No staging environment: the Phase 1 gate runs locally and in CI, not on a staging deployment as SPEC M13 asks. | POC_EXIT row 1 | High |
| TECH-4 | Files live in Postgres with a 4 MB cap on a 0.5 GB free database; real deal rooms (audited accounts, valuation reports, photos) will exceed both. | OPEN_QUESTIONS "Files are stored in Postgres" | High |
| TECH-5 | No error monitoring or tracing in production (Sentry and OpenTelemetry optional, not configured); failures are visible only in Vercel logs. | OPEN_QUESTIONS "Sentry and OpenTelemetry are optional" | Medium |
| TECH-6 | Outside penetration test not done. | POC_EXIT row 2 | Blocker |
| TECH-7 | Background work runs inside web requests (no job queue), so a slow vendor call holds a page; Inngest or a worker is planned but not built. | OPEN_QUESTIONS Vercel Cron deviation | Medium |
| TECH-8 | Uploaded borrower files in the deal room are not watermarked per lender (only the generated information memorandum is). | OPEN_QUESTIONS "Borrower files in the deal room are logged but not stamped" | Medium |

## 5. Head of Sales

Cares about: leads in, conversion, partner channel growth, speed to mandate, giving RMs a clean
pipeline view.

Works today: leads, activities, qualification checklist, mandate letter with test e-sign, referral
partners with agreements and codes, partner portal showing referred leads' status, payouts.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| SALES-1 | Duplicate leads and partner attribution: see OPS-4. A second partner can refer a company already in the pipeline and both believe they will be paid. | `referLead` | High |
| SALES-2 | No RM pipeline view with targets: no per-RM pipeline, conversion or fee totals; no targets. | `listLeads` filters by "mine"; MIS has no per-RM breakdown | Medium |
| SALES-3 | No follow-up reminders on leads: activities are logged but an RM cannot set a next-action date that reminds them. | `activitySchema` has no due date | Medium |
| SALES-4 | Partners cannot see what they have earned or been paid (payout statement). | `partnerPortal` returns leads and status; payouts are staff-only | Medium |
| SALES-5 | No lost-reason analysis: rejected leads carry a free-text reason, not a category, so "why we lose" cannot be counted. | `rejectLead` takes `reason: string` | Low |

## 6. Head of Credit and Underwriting

Cares about: sound decisions, policy enforced by the system, numbers that tie back to sources, a
record that stands up to a lender's or auditor's challenge.

Works today: spreading with mapping, ratios, seven pillars, scorecards with versions, fraud checks,
collateral and security cover per lender profile, memo with numeric verification, deviations,
delegated limits, committee with quorum, preparer and originator separation, decline with revisit
date.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| CR-1 | No group or connected-party exposure: the platform does not add up exposure across deals of the same promoter group, so a borrower group can be split across deals under a limit. | No group or related-party link between borrower organisations | High |
| CR-2 | No repayment schedule: DSCR uses a level yearly repayment assumption, and the memo and term sheet carry no amortisation schedule. | OPEN_QUESTIONS "DSCR with the proposed loan" and "approved memo PDF" | High |
| CR-3 | Scorecard bands, grades, cross-check tolerances and the matching weights are placeholders, not the credit policy. | OPEN_QUESTIONS | High |
| CR-4 | PDF bank statements are not read (CSV only); a PDF becomes a manual keying task. | OPEN_QUESTIONS "Bank statement reading uses CSV files" | Medium |
| CR-5 | Memo narrative is checked only for numbers; claims in words are not verified. | OPEN_QUESTIONS "Credit memo numbers" | Low |
| CR-6 | No post-approval change control: lenders can commit at a longer tenor or with new conditions than credit approved, and the term sheet is issued on those terms without going back to credit. The amount is protected (the term sheet needs allocations equal to the loan), the tenor and conditions are not. | `issueTermSheet` checks the total only | High |
| CR-7 | Covenant waivers and annual-accounts covenants (stock statements, drawing power) are not supported. | OPEN_QUESTIONS "Covenants are tested on quarterly figures" | Medium |

## 7. Lender

Cares about: seeing only deals that fit its policy, a complete and honest pack, a clear record of
what it was shown, fair treatment versus other lenders, its own portfolio.

Works today: invite-only sign-in with second factor, agreement before any deal, requirement profile
with platform checker, anonymous teaser, NDA, deal room with view log, Q&A shared with all lenders,
commitments, term sheet, disbursement confirmation, portfolio with released reports.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| LEN-1 | Borrower files in the room are not watermarked per lender (TECH-8): a leaked file cannot be traced to the lender. | OPEN_QUESTIONS | Medium |
| LEN-2 | No data export or API for the lender's own credit system: the lender re-keys the deal. | SPEC M17 (Phase 2) | Medium |
| LEN-3 | A lender can withdraw a firm commitment with no reason recorded, and the borrower is not told; only a re-match task is raised for staff. | `submitCommitment` with status "withdrawn" takes no reason | Medium |
| LEN-4 | No covenant waiver or consent request flow between lenders on the same deal. | OPEN_QUESTIONS covenants | Medium |
| LEN-5 | The lender agreement terms (fee, non-circumvention) are placeholders, not a lawyer's text. | OPEN_QUESTIONS | Blocker |

## 8. Borrower

Cares about: a simple, fast process; knowing what is needed and where the deal stands; control
over its data; clear fees; being told plainly if the answer is no.

Works today: borrower portal with company, consents, documents, tasks, mandate letters, lender list
approval, term sheet acceptance, invoices, quarterly figures, complaints.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| BOR-1 | Mobile one-time codes are not available (email only), and most promoters work from a phone. | OPEN_QUESTIONS "Mobile one-time codes" | High |
| BOR-2 | The borrower cannot see which lenders opened its files and when. Staff see the view log; the borrower whose data it is does not. | `deal_views` read by staff and in `roomStaffView` only | Medium |
| BOR-3 | No Hindi or regional language. | No i18n in the app | Medium |
| BOR-4 | No borrower request to access, correct or erase its personal data (promoters, directors, guarantors), which the DPDP Act gives them. | No data-rights request flow (see CMP-2) | High |
| BOR-5 | A declined borrower is told the revisit date but not a reason category it can act on. | `recordDecisionTx` notifies with the revisit date | Low |

## 9. Legal

Cares about: enforceable documents, signatures that hold up, the arranger's legal status,
non-circumvention, records kept as long as the law and contracts require.

Works today: mandate letters, referral agreements, lender agreements, NDAs and term sheets with
recorded typed signatures, time, address and SHA-256; text changes refuse an old signature.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| LEG-1 | E-sign is a test signature (typed name), not Aadhaar e-sign or DSC; stamp duty on agreements is not handled. | OPEN_QUESTIONS "E-sign is a test signature" | Blocker |
| LEG-2 | All agreement texts are placeholders written by the build, not counsel. | OPEN_QUESTIONS lender agreement terms | Blocker |
| LEG-3 | Arranger vs Lending Service Provider status is undecided; the borrower-facing disclosures depend on it. | OPEN_QUESTIONS decision 1 | Blocker |
| LEG-4 | No legal hold or retention schedule: records can't be frozen for a dispute, and nothing enforces how long they are kept. | OPEN_QUESTIONS decision 6; no retention screen | High |
| LEG-5 | Non-circumvention is recorded (views, NDA) but there is no report that ties a later direct deal back to the lender's access record. | `deal_views` exist; no report | Medium |
| LEG-6 | No platform terms of use or privacy notice shown or accepted at first sign-in. | No terms or privacy acceptance in sign-in | High |

## 10. Compliance

Cares about: KYC and AML done and evidenced, consent before data use, complaints handled on time,
controls tested, data kept only as long as allowed.

Works today: KYC/KYB via test adapters, sanctions and PEP screening via test lists with review,
consent register and withdrawal, data pull refused without consent, complaints with time limit and
escalation, control register and testing, exceptions, consent register export.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| CMP-1 | Data retention is not enforced and there is no retention screen; nothing deletes data when consent ends or the retention period passes. | OPEN_QUESTIONS decision 6 | High |
| CMP-2 | No data-rights requests (access, correction, erasure, grievance under the DPDP Act) with a time limit and audit. | No flow | High |
| CMP-3 | Sanctions and PEP lists are test lists; KYC, KYB and bureau are test adapters. | OPEN_QUESTIONS decision 5 | Blocker |
| CMP-4 | Staff reading a borrower's records is logged only for document downloads. SPEC 5.1 asks for every platform staff access to borrower data to be logged as a data access event (company and person records, bureau results, data pulls). | `writeDataAccess` is called only in `documents/service.ts` | High |
| CMP-5 | Referral partners are not KYC'd or screened before they are paid. | `onboardPartner` has no KYC or screening step | High |
| CMP-6 | Support's read-only "view as" (SPEC 5.2) is in the role catalogue and the schema but cannot be started: there is no service or screen. Support can't help a borrower see what it sees. | `view_as.start` permission and `view_as_grants` table exist; no service | Medium |

## 11. Regulator (RBI-style supervisory view)

Cares about: who is accountable for what, data kept in India, a complete and tamper-evident record,
fair treatment of borrowers, complaints, outsourcing risk, being able to inspect.

Works today: hash-chained audit log with nightly verification; read-only auditor role; named
approver on every credit decision; delegated limits and committee; complaints with escalation;
consent register; incident runbook naming CERT-In and the DPDP Board.

| ID | Gap | Evidence | Severity |
|---|---|---|---|
| REG-1 | Data stored outside India (TECH-1). The RBI's digital lending rules require borrower data to be stored in India; the arranger's lenders will need the same. | Hosting in iad1 | Blocker |
| REG-2 | Regulatory status undecided (LEG-3). If the platform is an LSP for its lenders, the Digital Lending Directions' obligations apply (key fact statement, disclosures, grievance officer, list of lenders on the website). | OPEN_QUESTIONS decision 1 | Blocker |
| REG-3 | No grievance redressal officer named to borrowers, and no escalation route outside the arranger shown. | `raiseGrievance` flow has no named officer or escalation text | High |
| REG-4 | Log retention: CERT-In expects ICT logs kept for 180 days within India; Vercel and Neon logs on the free plans are kept for days and outside India. | Hosting plans | High |
| REG-5 | No regulatory reporting (Phase 3) and no inspection export (a dated, read-only extract of the audit log, decisions and complaints for an inspector). | SPEC M26; audit export exists but no inspection pack | Medium |
| REG-6 | No record of the arranger's outsourcing (vendors, data processors) and their due diligence. | No vendor register | Medium |

---

## Defects the role testers found

Running the suites turned up five places where the platform claims a behaviour and does not deliver
it. Each fix is small; they top the ranked list. Details and evidence are in
[TEST_REPORT.md](TEST_REPORT.md).

| ID | Defect | Roles | Severity |
|---|---|---|---|
| DEF-3 | Signed mandate letters, accepted referral agreements, signed lender agreements and accepted term sheets can be changed after signature by any platform session. | Legal, Lender, Borrower, Regulator | High |
| DEF-5 | Notices to staff from borrower, lender, partner and agency actions are silently dropped (for example, risk is not told of a new complaint). | COO, Operations, Compliance, Lender, Regulator | High |
| DEF-4 | SoD rule 7 never fires, because exceptions never record who caused them. | Compliance, Regulator | High |
| DEF-1 | The reconciliation-breaks risk indicator is fixed at zero. | COO, Compliance | Medium |
| DEF-2 | The service hands a borrower's unreleased answer to the asking lender; only the page hides it. | Lender, Legal | Medium |

---

## Cross-check of the acceptance criteria that matter to every role

Most SPEC acceptance criteria already have automated tests (188 at the start of this review). The
role suites add 11 testers' views on top: each suite checks what that role relies on, from that
role's seat, and records each gap above that a test can show.
