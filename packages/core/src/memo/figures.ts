/**
 * Credit memo figures and their verification (SPEC 6.3). A memo's text refers to figures with
 * {{key}} tokens, which are filled from the deal's data when the memo is saved. Any number written
 * into the text by hand must equal a figure, so a memo cannot state a number the data does not
 * support. When the data changes after the memo was written, the memo is no longer verified.
 */
import { createHash } from "node:crypto";

export type Figure = { key: string; label: string; value: number | string | null; display: string; source: string };
export type Section = { key: string; title: string; text: string };
export type Deviation = { key: string; text: string };

export interface FigureInputs {
  amountPaise: bigint | string;
  tenorMonths: number | null;
  loanType: string;
  sector: string | null;
  ratios: {
    fiscalYear: string; revenue: number; ebitda: number; ebitdaMarginPct: number | null; revenueGrowthPct: number | null;
    debtToEbitda: number | null; interestCover: number | null; currentRatio: number | null; tolTnw: number | null; dscr: number | null; dscrWithProposed: number | null;
  } | null;
  securityCover: number | null;
  bureauScore: number | null;
  vintageYears: number | null;
  pillarAverage: number | null;
  score: { total: number; grade: string } | null;
  openRedFlags: number;
  proposedRatePct: number;
}

const crore = (rupees: number) => Math.round((rupees / 1e7) * 100) / 100;
const fmt = (v: number | null, suffix = "") => (v === null || v === undefined ? "not available" : `${v}${suffix}`);

/** The figures a memo may use, from the deal's data at this moment. */
export function buildFigures(i: FigureInputs): Figure[] {
  const amountCr = Math.round((Number(BigInt(i.amountPaise)) / 1e9) * 100) / 100;
  const r = i.ratios;
  const n = (key: string, label: string, value: number | null, source: string, suffix = ""): Figure => ({ key, label, value, display: fmt(value, suffix), source });
  return [
    n("amount_crore", "Loan amount (₹ crore)", amountCr, "Deal record"),
    n("tenor_months", "Tenor (months)", i.tenorMonths, "Deal record"),
    { key: "loan_type", label: "Loan type", value: i.loanType, display: i.loanType, source: "Deal record" },
    { key: "sector", label: "Sector", value: i.sector, display: i.sector ?? "not recorded", source: "Deal record" },
    { key: "fiscal_year", label: "Latest year spread", value: r?.fiscalYear ?? null, display: r?.fiscalYear ?? "not available", source: "Spread financials" },
    n("revenue_crore", "Revenue (₹ crore)", r ? crore(r.revenue) : null, "Spread financials"),
    n("ebitda_crore", "EBITDA (₹ crore)", r ? crore(r.ebitda) : null, "Spread financials"),
    n("ebitda_margin_pct", "EBITDA margin", r?.ebitdaMarginPct ?? null, "Spread financials", "%"),
    n("revenue_growth_pct", "Revenue growth", r?.revenueGrowthPct ?? null, "Spread financials", "%"),
    n("debt_to_ebitda", "Debt to EBITDA", r?.debtToEbitda ?? null, "Spread financials", "x"),
    n("interest_cover", "Interest cover", r?.interestCover ?? null, "Spread financials", "x"),
    n("current_ratio", "Current ratio", r?.currentRatio ?? null, "Spread financials", "x"),
    n("tol_tnw", "TOL to TNW", r?.tolTnw ?? null, "Spread financials", "x"),
    n("dscr", "DSCR (existing debt)", r?.dscr ?? null, "Spread financials", "x"),
    n("dscr_with_proposed", "DSCR with the proposed loan", r?.dscrWithProposed ?? null, `Spread financials, ${i.proposedRatePct}% assumed rate`, "x"),
    n("proposed_rate_pct", "Rate assumed for DSCR", i.proposedRatePct, "Underwriting assumptions", "%"),
    n("security_cover", "Security cover (market value)", i.securityCover, "Collateral register", "x"),
    n("bureau_score", "Lowest promoter bureau score", i.bureauScore, "Bureau pulls"),
    n("vintage_years", "Years in business", i.vintageYears, "Company record or MCA"),
    n("pillar_average", "Average pillar rating (1 to 5)", i.pillarAverage, "Pillar assessments"),
    n("score_total", "Scorecard points", i.score?.total ?? null, "Champion scorecard"),
    { key: "score_grade", label: "Scorecard grade", value: i.score?.grade ?? null, display: i.score?.grade ?? "not scored", source: "Champion scorecard" },
    n("open_red_flags", "Open red flags", i.openRedFlags, "Red-flag checks"),
  ];
}

export const FIGURE_KEYS = buildFigures({ amountPaise: 0n, tenorMonths: null, loanType: "", sector: null, ratios: null, securityCover: null, bureauScore: null, vintageYears: null, pillarAverage: null, score: null, openRedFlags: 0, proposedRatePct: 0 }).map((f) => f.key);

export interface CreditPolicy {
  min_dscr: number;
  max_debt_to_ebitda: number;
  min_security_cover: number;
  min_bureau_score: number;
  min_vintage_years: number;
  min_pillar_average: number;
}

/** Where the deal falls outside the arranger's credit policy. Each deviation must be acknowledged by whoever approves. */
export function findDeviations(figs: Figure[], policy: CreditPolicy): Deviation[] {
  const v = (k: string) => figs.find((f) => f.key === k)?.value as number | null | undefined;
  const out: Deviation[] = [];
  const below = (k: string, min: number, text: (x: number) => string, missing: string) => {
    const x = v(k);
    if (x === null || x === undefined) out.push({ key: k, text: missing });
    else if (x < min) out.push({ key: k, text: text(x) });
  };
  below("dscr_with_proposed", policy.min_dscr, (x) => `DSCR with the proposed loan is ${x}x, below the policy minimum of ${policy.min_dscr}x`, "DSCR with the proposed loan could not be worked out");
  const lev = v("debt_to_ebitda");
  if (lev === null || lev === undefined) out.push({ key: "debt_to_ebitda", text: "Debt to EBITDA could not be worked out" });
  else if (lev > policy.max_debt_to_ebitda) out.push({ key: "debt_to_ebitda", text: `Debt to EBITDA is ${lev}x, above the policy maximum of ${policy.max_debt_to_ebitda}x` });
  below("security_cover", policy.min_security_cover, (x) => `Security cover is ${x}x, below the policy minimum of ${policy.min_security_cover}x`, "No collateral is recorded");
  below("bureau_score", policy.min_bureau_score, (x) => `The lowest promoter bureau score is ${x}, below ${policy.min_bureau_score}`, "No bureau score is on file");
  below("vintage_years", policy.min_vintage_years, (x) => `${x} years in business, below ${policy.min_vintage_years}`, "Years in business are not known");
  below("pillar_average", policy.min_pillar_average, (x) => `The average pillar rating is ${x}, below ${policy.min_pillar_average}`, "The seven pillars have not been rated");
  const flags = v("open_red_flags") ?? 0;
  if (flags > 0) out.push({ key: "open_red_flags", text: `${flags} red flag(s) are still open` });
  return out;
}

export const DEFAULT_SECTIONS: Section[] = [
  { key: "summary", title: "Summary and recommendation", text: "We propose a {{loan_type}} of ₹{{amount_crore}} crore over {{tenor_months}} months for a borrower in {{sector}}. The champion scorecard gives {{score_total}} points, grade {{score_grade}}." },
  { key: "business", title: "Business and management", text: "Years in business: {{vintage_years}}. Average rating across the seven pillars: {{pillar_average}}." },
  { key: "financials", title: "Financial performance", text: "In {{fiscal_year}} revenue was ₹{{revenue_crore}} crore with EBITDA of ₹{{ebitda_crore}} crore, a margin of {{ebitda_margin_pct}}. Revenue grew {{revenue_growth_pct}}." },
  { key: "debt", title: "Debt and repayment capacity", text: "Debt to EBITDA is {{debt_to_ebitda}} and interest cover is {{interest_cover}}. DSCR is {{dscr}} today and {{dscr_with_proposed}} with the proposed loan at an assumed rate of {{proposed_rate_pct}}." },
  { key: "liquidity", title: "Liquidity and leverage", text: "The current ratio is {{current_ratio}} and TOL to TNW is {{tol_tnw}}." },
  { key: "security", title: "Security", text: "Security cover on market value is {{security_cover}}." },
  { key: "conduct", title: "Credit history and conduct", text: "The lowest promoter bureau score is {{bureau_score}}. Open red flags: {{open_red_flags}}." },
  { key: "risks", title: "Key risks and mitigants", text: "Write the key risks here and how each is covered." },
  { key: "conditions", title: "Proposed conditions", text: "Write the conditions before disbursement and the covenants here." },
];

/** Section order for each lender memo format (M6 profiles name the format). */
export const FORMAT_SECTIONS: Record<string, string[]> = {
  arranger_standard: DEFAULT_SECTIONS.map((s) => s.key),
  bank_format: ["summary", "financials", "debt", "liquidity", "security", "business", "conduct", "risks", "conditions"],
  nbfc_short: ["summary", "debt", "security", "risks", "conditions"],
};

const TOKEN = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function fillText(text: string, figs: Figure[]) {
  const map = new Map(figs.map((f) => [f.key, f.display]));
  return text.replace(TOKEN, (_m, k: string) => map.get(k) ?? `{{${k}}}`);
}

/** Numbers allowed in free text without a token: small counts, years, and anything equal to a figure. */
function numberAllowed(n: number, figs: Figure[]) {
  if (Number.isInteger(n) && n >= 0 && n <= 12) return true; // counts like "two" written as digits
  if (Number.isInteger(n) && n >= 1990 && n <= 2100) return true; // years
  return figs.some((f) => typeof f.value === "number" && Math.abs(f.value - n) < 0.005);
}

/**
 * Checks the sections against the figures. Problems: an unknown token, a number in the text that
 * matches no figure, a required section left empty or still holding the template's placeholder.
 */
export function verifySections(sections: Section[], figs: Figure[]) {
  const problems: string[] = [];
  const keys = new Set(figs.map((f) => f.key));
  for (const s of sections) {
    if (s.text.trim().length < 10) problems.push(`"${s.title}" is empty`);
    if (/^Write the /.test(s.text.trim())) problems.push(`"${s.title}" still has the template's placeholder`);
    for (const m of s.text.matchAll(TOKEN)) if (!keys.has(m[1]!)) problems.push(`"${s.title}" refers to an unknown figure {{${m[1]}}}`);
    const bare = s.text.replace(TOKEN, " ").replace(/FY\s?\d{2,4}(-\d{2,4})?/gi, " ");
    for (const m of bare.matchAll(/(?<![\w.])(\d+(?:,\d{2,3})*(?:\.\d+)?)(?![\w])/g)) {
      const n = Number(m[1]!.replace(/,/g, ""));
      if (!numberAllowed(n, figs)) problems.push(`"${s.title}" states ${m[1]}, which matches no figure. Use a {{figure}} reference instead`);
    }
  }
  return { ok: problems.length === 0, problems };
}

export function figuresHash(figs: Figure[]) {
  return createHash("sha256").update(JSON.stringify(figs.map((f) => [f.key, f.value]))).digest("hex");
}

/** What changed between the figures a memo was written on and the figures now. */
export function changedFigures(before: Figure[], now: Figure[]) {
  const m = new Map(now.map((f) => [f.key, f]));
  return before.filter((b) => JSON.stringify(m.get(b.key)?.value ?? null) !== JSON.stringify(b.value)).map((b) => ({ key: b.key, label: b.label, was: b.display, now: m.get(b.key)?.display ?? "not available" }));
}
