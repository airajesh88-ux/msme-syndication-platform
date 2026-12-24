const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });

/** Fee and non-circumvention agreement with a lender. Synthetic PoC template, not legal advice. */
export function lenderAgreementText(a: { lenderName: string; code: string; feeBps: number; nonCircumventionMonths: number; issuedAt: Date; version: number }) {
  return [
    `LENDER FEE AND NON-CIRCUMVENTION AGREEMENT (version ${a.version}) — SYNTHETIC PROOF OF CONCEPT`,
    ``,
    `Date: ${day(a.issuedAt)}`,
    `Lender: ${a.lenderName} (lender code ${a.code})`,
    `Arranger: Arranger Platform (demo)`,
    ``,
    `1. Introductions. The Arranger may introduce borrowers to the Lender through the platform. The Lender decides on its own credit process whether to lend.`,
    `2. Confidentiality. Borrower information is shared only after the Lender accepts a deal's confidentiality terms, is used only to assess that deal, and is not passed on.`,
    `3. Non-circumvention. For ${a.nonCircumventionMonths} months from an introduction, the Lender will not deal with that borrower on that financing except through the Arranger.`,
    `4. Fee. Where the Lender's own policy allows it, the Lender pays the Arranger ${pct(a.feeBps)} of the amount it disburses on an introduced deal, plus GST. The borrower's arrangement fee is separate.`,
    `5. No money handled. The Arranger does not collect, hold or move loan money.`,
    `6. Requirement profile. The Lender keeps its requirement profile current on the platform; the Arranger uses it to decide which deals to show.`,
    `7. Term. Either party may end this agreement with 30 days' written notice. Clauses 2 and 3 survive for introductions made before the end.`,
    `8. Law. Indian law applies.`,
    ``,
    `Signed for the Lender by an authorised signatory through the platform's electronic signature.`,
  ].join("\n");
}
