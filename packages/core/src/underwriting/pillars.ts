import { z } from "zod";

/** The seven-pillar assessment (SPEC 6.2), configurable: pillars and their checklist questions. */
export const pillarsSchema = z
  .array(
    z
      .object({
        key: z.string().regex(/^[a-z_]+$/),
        name: z.string().min(3),
        questions: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]+$/), text: z.string().min(5) }).strict()).min(1).max(15),
      })
      .strict(),
  )
  .length(7, "There are seven pillars");
export type Pillars = z.infer<typeof pillarsSchema>;

export const DEFAULT_PILLARS: Pillars = [
  { key: "promoter", name: "Promoter and management", questions: [
    { key: "experience", text: "Promoters have at least five years in this line of business" },
    { key: "bureau_clean", text: "Promoter bureau reports show no defaults or settlements" },
    { key: "second_line", text: "There is a second line of management" },
  ] },
  { key: "business", name: "Business and industry", questions: [
    { key: "customer_concentration", text: "No single customer is more than 40% of sales" },
    { key: "industry_outlook", text: "The industry outlook is stable or improving" },
    { key: "capacity_use", text: "Capacity use supports the projected sales" },
  ] },
  { key: "financials", name: "Financial performance", questions: [
    { key: "profitable_two_years", text: "Profitable in each of the last two years" },
    { key: "audited_clean", text: "Audit reports carry no qualification" },
    { key: "working_capital", text: "Working capital cycle is in line with peers" },
  ] },
  { key: "cash_flow", name: "Cash flow and repayment", questions: [
    { key: "dscr_ok", text: "Projected DSCR stays above 1.25 through the tenor" },
    { key: "gst_bank_match", text: "GST sales and bank credits agree" },
    { key: "no_bounces", text: "No cheque or mandate bounces in the last 12 months" },
  ] },
  { key: "collateral", name: "Collateral and security", questions: [
    { key: "title_clear", text: "Title to the main collateral is clear" },
    { key: "valuation_current", text: "Valuation is less than a year old" },
    { key: "insured", text: "Charged assets are insured with the lender as loss payee" },
  ] },
  { key: "compliance", name: "Compliance and legal", questions: [
    { key: "statutory_dues", text: "No overdue statutory dues (GST, PF, ESI, TDS)" },
    { key: "litigation", text: "No material litigation against the company or promoters" },
    { key: "licences", text: "Licences and environmental clearances are current" },
  ] },
  { key: "banking", name: "Banking conduct", questions: [
    { key: "limits_regular", text: "Existing limits are run within sanctioned levels" },
    { key: "no_overdues", text: "No overdues with existing lenders" },
    { key: "relationships", text: "Banking relationships are stable (no frequent switching)" },
  ] },
];
