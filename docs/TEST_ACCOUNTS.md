# Test accounts (synthetic data only)

All the accounts below use the password set in `SEED_PASSWORD` (12 to 128 characters; re-applied on every
production deploy, which also clears lockouts). Staff and lender accounts set up an authenticator
app at first sign-in; borrower admins too. Borrower finance, partner and agency users can sign in
without one. Borrower users can also ask for an emailed one-time code.

`scripts/role-walkthrough.ts` signs in as every account and opens every screen; run it after changes.

| Account | Role | Lands on | Admin screens (Deals and Tasks are in the header for staff with those permissions) |
|---|---|---|---|
| admin@arranger.example.test | Platform admin | Staff workspace | All 14 |
| admin2@arranger.example.test | Platform admin (second person for approvals) | Staff workspace | All 14 |
| risk@arranger.example.test | Risk and compliance (independent checker) | Staff workspace | All except Invitations |
| auditor@arranger.example.test | Auditor (read only) | Staff workspace | All except Invitations, read only |
| head@arranger.example.test | Credit head | Staff workspace | Configuration, Approvals (own proposals), controls hub; can override a stage rule with a reason |
| rm@arranger.example.test | Relationship manager | Staff workspace | Invitations (borrower companies only) |
| ceo@arranger.example.test | C-level executive | Staff workspace | Sign-ups (approves borrowers and lenders alone), Borrowers, Lenders, Partners, C-level accounts |
| support@arranger.example.test | Support | Staff workspace | Users, Organisations (view only) |
| analyst@ / officer@ / committee@ / structuring@ / portfolio@ / finance@ / finance2@arranger.example.test | Credit, structuring, portfolio and finance staff | Staff workspace | Deals and Tasks; the credit officer also sees the controls hub and clears exceptions; the two finance users have Finance (one makes, the other checks) |
| lender.admin@bank.example.test | Lender admin, Demo Bank | Lender portal | Team invitations for own bank |
| lender.credit@bank.example.test | Lender credit, Demo Bank | Lender portal | None |
| lender.admin@nbfc.example.test | Lender admin, Demo NBFC | Lender portal | Team invitations for own NBFC |
| owner@castings.example.test | Borrower admin, Precision Castings | Borrower portal | Team invitations for own company |
| accounts@castings.example.test | Borrower finance, Precision Castings | Borrower portal | None |
| owner@textiles.example.test | Borrower admin, Shakti Textiles | Borrower portal | Team invitations for own company |
| partner@ca.example.test | Referral partner | Partner portal | None |
| valuer@valuers.example.test | Valuation agency | Agency portal | None |

## Scenarios worth trying
0. C-level sole approval: as ceo, open Sign-ups, pick a borrower or lender sign-up and press
   "Approve now (C-level)". It takes effect at once, is logged as signup.sole_approved, and a notice
   goes to risk and compliance (Admin > Outbox). As ceo, Staff > C-level accounts proposes another
   C-level account; admin or risk approves it under Approvals.
1. Maker and checker: as admin, assign a privileged role on a user's page; it waits in Approvals.
   Sign in as admin2 and approve it. The same admin cannot approve their own request.
2. Credit policy: as head, propose a change to delegated limits under Configuration; approve it as risk.
3. Separation of duties: as auditor, every screen opens but nothing can be changed.
4. Lockout: five wrong passwords lock an account for 15 minutes and alert risk and compliance.
5. Tenant isolation: a lender admin sees and invites only within their own bank.
6. Deal workflow: as rm, open Deals and create a deal. The stage waits for its task; do it under
   Tasks, then move the deal on. At "Qualified" the borrower (owner@castings) gets a task in its own
   Tasks page. As head, approve a deal above ₹1 crore (the officer's limit refuses it).
7. Deadlines: a task that misses its deadline moves to the manager's "Escalated to you" list; a
   second miss raises an exception under Exceptions, which risk or the credit officer clears.
8. Controls hub: as risk, record a failed test for ACC-01 under Control register; it raises an
   exception, and the risk indicators update.
9. Referral to mandate: as partner@ca, accept the referral agreement and refer a business. As rm,
   take it under Leads, answer the checklist, and convert it into a deal (choose Precision Castings).
   Send the mandate letter from the deal. As owner@castings, sign it under Mandate letters and do the
   profile task under Tasks. As rm, move the deal to Mandated. The partner sees "Became a deal".
10. Onboarding: as owner@castings, look at Company, Consents and Documents. Deal DL-1001 shows a
    finished checklist. For a deal at "Borrower onboarding", upload under Documents; as analyst,
    accept or send back each file on the deal page, and run the KYC checks. The deal cannot move to
    Analysis until every required document is accepted and every promoter and director is verified.
    A data pull without a current consent is refused; see Admin, Consent register.
11. Lenders: as lender.admin@nbfc, open Onboarding and sign the waiting agreement (Neha is the
    verified signatory). As lender.admin@bank, open Requirement profile and propose a change; as
    structuring@arranger, open Lenders, Demo Bank Ltd, and approve or send it back. A lender sees
    no deal until its agreement is signed and a deal is shared with it.
12. Data layer: as analyst@arranger, open deal DL-1001, then Data and cross-checks. Run all pulls,
    read the uploaded bank statement, key in the audited revenue, and run the cross-checks. Each
    figure shows its source. A source that fails becomes a task for the analyst (try a borrower
    whose GSTIN starts with 99 to see it).
13. Underwriting: as analyst@arranger, open DL-1001, then Underwriting. Set the tenor and sector,
    paste a statement CSV (first column a line name, then FY2025, FY2024...), map any unknown line
    names, add collateral, assess the seven pillars, run the red-flag checks, the scorecards and the
    lender gap analysis. Give a valuation to Demo Valuers; as valuer@valuers, submit it in the agency
    workspace; as the analyst, accept it. Red flags are cleared by officer@arranger or head@arranger.
14. Credit memo and approval: two demo deals wait in "In approval": Plant modernisation (₹4 crore)
    and Foundry expansion (₹7.5 crore). As head@arranger, open Plant modernisation, then Credit memo:
    the numbers are verified and three deviations are listed. Approve without ticking the
    acknowledgement (refused), then tick it and approve; download the PDF. For Foundry expansion,
    which is above the committee threshold, open a committee meeting and vote; then sign in as
    committee@arranger and cast the second vote. As analyst@arranger, edit a memo on a deal in
    "Credit memo draft" and type a number that matches no figure to see the check refuse it.
15. Matching and deal room: "Press line upgrade" is approved and its teaser waits for Demo Bank. As
    lender.admin@bank, open Opportunities: the teaser shows no company name. Sign the NDA and open
    the deal room; now the borrower is named. As structuring@arranger, open the deal, then Matching
    and deal room: see the match results with the reason for each score, share the information
    memorandum, and watch the views log fill as the bank downloads it (its copy is watermarked with
    the bank's name and the user's email). As lender.credit@bank, ask a question and make a firm
    commitment; as accounts@castings, answer it under Lenders; as structuring, release the answer,
    allocate the commitment and issue the term sheet; as owner@castings, accept it under Lenders.
    After you approve Plant modernisation (scenario 14), run matching on it from its deal room page.
16. Closing and fees: "Paint shop automation" is at closing with one condition open. As
    structuring@arranger, open it, then Closing and fees, and mark the insurance condition met. As
    lender.credit@bank, open the deal under Opportunities and confirm the disbursement of ₹3.5 crore:
    the fee invoice (₹3,50,000 plus 18% GST) is raised at once. As finance@arranger, open Finance and
    record the receipt; as owner@castings, see it under Closing and invoices. For payouts: as
    finance@arranger add a payee and a bank account (an account ending 0000 fails the name match);
    as finance2@arranger record the call-back. A payout to a partner needs a deal that came from the
    partner's lead and is fully disbursed; whoever creates it, or added the bank account, cannot
    approve it. Run the reconciliation from Finance.
17. Monitoring: "CNC machining centre" is disbursed and in monitoring. Its Q3 figures broke the DSCR
    covenant, so it has an alert and is on the watchlist. As portfolio@arranger, open it, then
    Monitoring: see the results, close the alert with a note, and prepare a Q3 report. The Q2 report
    waits for release: you cannot release your own; head@arranger can. As lender.credit@bank, see
    the submissions and released reports under Portfolio. As accounts@castings, see the covenants
    under Quarterly figures.
18. Compliance: as owner@castings (or any lender or partner user), raise a complaint under
    Complaints. As risk@arranger, open Compliance: handle complaints, screen a borrower (a person
    named with "Sanctioned" or "Minister" gives a possible match to review), and download the
    consent register. Management information (MIS) is under MIS for head, risk, finance,
    structuring, portfolio and auditor.
