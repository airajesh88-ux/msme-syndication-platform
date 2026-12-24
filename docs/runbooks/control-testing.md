# Control testing by risk and compliance

Every control in the register (Admin → Controls) is tested by risk and compliance, who did not build
it and do not operate it. Automated controls record a run each time their job runs; a person also
re-performs them each quarter. Manual controls are performed and evidenced by their owner, and checked
by risk. Record every test in the controls hub (Record a test), with the result and an evidence
reference; a failed test raises an exception automatically.

## Quarterly test plan
| Control | What risk does to test it | Evidence |
|---|---|---|
| AUD-01 Audit chain | Admin → Audit → Verify; check the daily job's runs for the quarter all passed; on a copy, edit one audit row and confirm verification fails | Screenshot of verify, job run list |
| MC-01 Maker and checker | Propose a role change and a configuration change as one admin; confirm neither takes effect until a second person approves, and the proposer cannot approve | Approval records |
| SOD-01 Segregation of duties | Try each rule as the wrong person: memo preparer approving, payout maker approving, report preparer releasing, bank account adder approving a payout; each must be refused with its rule number | Denials in the audit log |
| MFA-01 Step-up | Wait 10 minutes after sign-in, then release a lender report or approve a payout; a second-factor prompt must appear | Audit entry of the step-up |
| WF-01 / WF-02 Stage rules and overrides | Try to move a deal with open required tasks; review every override in the quarter and confirm each has a reason and was reviewed by someone else | Override KRI, review notes |
| SLA-01 Deadlines | Pick three missed deadlines; confirm escalation to the manager and an exception on the second miss | Exceptions list |
| EXC-01 Exception ageing | Pick the oldest open exceptions; confirm escalation and that nobody cleared their own | Exception history |
| KRI-01 Indicators | Compare two indicator readings with a manual count | Reading and count |
| ACC-01 Access review | Export users and roles; each manager confirms their people; remove leavers | Signed-off export |
| REC-01 Deals against mandates | Sample five deals past "Mandated"; each has a signed mandate letter; the daily reconciliation shows no open breaks or each break has an owner | Reconciliation run list |
| REC-02 Disbursements, invoices, receipts | Sample five disbursed deals; invoice equals the fee letter plus GST; receipts match the bank statement | Invoice, receipt, bank line |
| REC-03 Referral payouts | Sample all payouts; each is for a fully disbursed deal from that partner's lead, with tax deducted at the configured rate, approved by people who neither made it nor added the account | Payout record and batch file |
| DOC-01 Document integrity | Upload a file and confirm it cannot be opened until scanned; confirm a signed letter cannot be edited | Document history |
| DATA-01 / DATA-02 Data cross-checks and fallback | Load a deal with a known GST and bank mismatch; confirm an exception; pause a source and confirm the analyst task | Exception and task |
| CON-01 Consent | Withdraw a consent and try a data pull; it must be refused; download the consent register | Refusal and register file |
| CR-01 / CR-02 Memo and authority | Type a number in a memo that is not in the data (refused); approve above an officer's limit (refused); approve above the committee threshold without quorum (refused) | Denials |
| MON-01 Covenant monitoring | Check each breach in the quarter had an alert within the configured hours and each overdue submission was chased | Monitoring page, job runs |
| GRV-01 Complaints | Check each complaint was resolved within its limit or escalated, with an exception | Compliance page |
| AML-01 Screening | Screen a borrower whose director is named with "Sanctioned" (test list); confirm review is needed and a confirmed match raises an exception | Screening record |

## Before the Phase 1 gate
The gate needs all key controls tested. Risk and compliance runs the plan above once on staging with
the synthetic deals from `scripts/phase1-deals.ts`, records each test in the controls hub, and
attaches this page with the results.
