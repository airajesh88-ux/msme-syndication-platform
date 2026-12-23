import { createHash } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const inr = (paise: bigint) => `₹${(paise / 100n).toLocaleString("en-IN")}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });

/** Mandate letter text, generated from the deal and the approved fee configuration. Synthetic PoC template. */
export function mandateLetterText(a: {
  dealCode: string;
  dealName: string;
  borrowerName: string;
  amountPaise: bigint;
  loanType: string;
  feeBps: number;
  feePaise: bigint;
  minimumFeePaise: bigint;
  gstBps: number;
  exclusivityDays: number;
  validityDays: number;
  issuedAt: Date;
  version: number;
}) {
  const validTo = new Date(a.issuedAt.getTime() + a.validityDays * 86_400_000);
  return [
    `MANDATE LETTER (version ${a.version}) — SYNTHETIC PROOF OF CONCEPT, NOT A REAL OFFER`,
    ``,
    `Date: ${day(a.issuedAt)}`,
    `Reference: ${a.dealCode}`,
    `To: ${a.borrowerName} ("the Company")`,
    `From: Arranger Platform (demo) ("the Arranger")`,
    ``,
    `1. Mandate. The Company appoints the Arranger to arrange a ${a.loanType.toLowerCase()} of up to ${inr(a.amountPaise)} for "${a.dealName}" from one or more regulated lenders.`,
    `2. Role. The Arranger is an arranger only. It does not lend, does not commit any lender to lend, and does not collect or hold loan money.`,
    `3. Fee. On disbursement, the Company pays an arrangement fee of ${pct(a.feeBps)} of the amount disbursed, at least ${inr(a.minimumFeePaise)}, plus GST at ${pct(a.gstBps)}. On the full amount the fee is ${inr(a.feePaise)} plus GST. No fee is payable if no loan is disbursed.`,
    `4. Exclusivity. For ${a.exclusivityDays} days from signing, the Company will not appoint another arranger for this financing.`,
    `5. Information and consent. The Company will provide accurate information and documents, and consents to the Arranger sharing them with prospective lenders under confidentiality, as recorded in its consents.`,
    `6. Non-circumvention. Lenders introduced by the Arranger are introduced under this mandate for 12 months.`,
    `7. Validity. This letter can be signed until ${day(validTo)}. Either party may end the mandate with 15 days' written notice.`,
    `8. Law. Indian law applies.`,
    ``,
    `Signed for the Company by an authorised signatory through the platform's electronic signature.`,
  ].join("\n");
}

export function referralAgreementText(a: { partnerName: string; code: string; feeBps: number; issuedAt: Date; version: number }) {
  return [
    `REFERRAL AGREEMENT (version ${a.version}) — SYNTHETIC PROOF OF CONCEPT`,
    ``,
    `Date: ${day(a.issuedAt)}`,
    `Partner: ${a.partnerName} (partner code ${a.code})`,
    `Arranger: Arranger Platform (demo)`,
    ``,
    `1. Referrals. The Partner may refer manufacturing businesses that want debt finance, with their permission to be contacted.`,
    `2. Fee. For each referred business whose loan is disbursed through the Arranger, the Arranger pays the Partner ${pct(a.feeBps)} of the amount disbursed, after tax deducted at source. Nothing is paid for referrals that do not disburse.`,
    `3. No advice or promises. The Partner will not promise approval, rates or terms, and will not collect money from the business.`,
    `4. Data. The Partner shares only what the business has agreed to share, and sees only the status of its own referrals.`,
    `5. Term. Either party may end this agreement with 30 days' written notice. Fees on referrals made before the end stay payable.`,
    `6. Law. Indian law applies.`,
  ].join("\n");
}
