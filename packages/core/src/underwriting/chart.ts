/**
 * The standard chart for spreading (M8) and the ratio engine. Amounts are integer paise as
 * strings; ratios are plain numbers rounded to 2 decimals. Pure functions, covered by golden tests.
 */
export const STANDARD_LINES = {
  revenue: { label: "Revenue from operations", part: "pl" },
  cogs: { label: "Cost of materials and goods", part: "pl" },
  employee_costs: { label: "Employee costs", part: "pl" },
  other_opex: { label: "Other operating expenses", part: "pl" },
  depreciation: { label: "Depreciation and amortisation", part: "pl" },
  interest: { label: "Finance costs (interest)", part: "pl" },
  tax: { label: "Tax", part: "pl" },
  pat: { label: "Profit after tax", part: "pl" },
  net_fixed_assets: { label: "Net fixed assets", part: "bs" },
  inventory: { label: "Inventory", part: "bs" },
  receivables: { label: "Trade receivables", part: "bs" },
  cash: { label: "Cash and bank", part: "bs" },
  other_current_assets: { label: "Other current assets", part: "bs" },
  equity: { label: "Net worth (equity and reserves)", part: "bs" },
  long_term_debt: { label: "Long-term borrowings", part: "bs" },
  current_maturities: { label: "Current maturities of long-term debt", part: "bs" },
  short_term_debt: { label: "Short-term borrowings (working capital)", part: "bs" },
  payables: { label: "Trade payables", part: "bs" },
  other_current_liabilities: { label: "Other current liabilities", part: "bs" },
} as const;
export type LineKey = keyof typeof STANDARD_LINES;
export const LINE_KEYS = Object.keys(STANDARD_LINES) as LineKey[];
export type Lines = Partial<Record<LineKey, string>>;

const r2 = (n: number) => Math.round(n * 100) / 100;
const v = (l: Lines, k: LineKey) => Number(BigInt(l[k] ?? "0")) / 100; // rupees as a number for ratios

export interface ProposedLoan {
  amountPaise: bigint | string;
  tenorMonths: number;
  ratePct: number;
}

export interface Ratios {
  fiscalYear: string;
  revenue: number;
  ebitda: number;
  ebitdaMarginPct: number | null;
  revenueGrowthPct: number | null;
  totalDebt: number;
  debtToEbitda: number | null;
  interestCover: number | null;
  currentRatio: number | null;
  tolTnw: number | null;
  dscr: number | null;
  dscrWithProposed: number | null;
  patMarginPct: number | null;
  /** Unrounded values for policy and lender checks, so 1.245 fails a minimum of 1.25 (screens show the rounded ones). */
  exact?: { dscrWithProposed: number | null; debtToEbitda: number | null };
}

const div = (a: number, b: number) => (b === 0 ? null : r2(a / b));

/**
 * Ratios for the latest year, using the year before for growth.
 * DSCR = (PAT + depreciation + interest) / (interest + current maturities).
 * With the proposed loan, a level yearly principal (amount / tenor in years) and a first year's
 * interest on the full amount are added to the denominator.
 */
export function computeRatios(years: { fiscalYear: string; lines: Lines }[], proposed?: ProposedLoan): Ratios | null {
  if (years.length === 0) return null;
  const sorted = [...years].sort((a, b) => b.fiscalYear.localeCompare(a.fiscalYear));
  const cur = sorted[0]!.lines;
  const prev = sorted[1]?.lines;
  const revenue = v(cur, "revenue");
  const ebitda = revenue - v(cur, "cogs") - v(cur, "employee_costs") - v(cur, "other_opex");
  const totalDebt = v(cur, "long_term_debt") + v(cur, "current_maturities") + v(cur, "short_term_debt");
  const currentAssets = v(cur, "inventory") + v(cur, "receivables") + v(cur, "cash") + v(cur, "other_current_assets");
  const currentLiabilities = v(cur, "short_term_debt") + v(cur, "current_maturities") + v(cur, "payables") + v(cur, "other_current_liabilities");
  const outsideLiabilities = totalDebt + v(cur, "payables") + v(cur, "other_current_liabilities");
  const cashAccrual = v(cur, "pat") + v(cur, "depreciation") + v(cur, "interest");
  const service = v(cur, "interest") + v(cur, "current_maturities");
  let dscrWithProposed: number | null = null;
  let dscrWithProposedExact: number | null = null;
  if (proposed && proposed.tenorMonths > 0) {
    const amount = Number(BigInt(proposed.amountPaise)) / 100;
    const yearlyPrincipal = amount / (proposed.tenorMonths / 12);
    const yearlyInterest = (amount * proposed.ratePct) / 100;
    const denominator = service + yearlyPrincipal + yearlyInterest;
    dscrWithProposed = div(cashAccrual, denominator);
    dscrWithProposedExact = denominator === 0 ? null : cashAccrual / denominator;
  }
  return {
    fiscalYear: sorted[0]!.fiscalYear,
    revenue: r2(revenue),
    ebitda: r2(ebitda),
    ebitdaMarginPct: revenue === 0 ? null : r2((ebitda / revenue) * 100),
    revenueGrowthPct: prev && v(prev, "revenue") !== 0 ? r2(((revenue - v(prev, "revenue")) / v(prev, "revenue")) * 100) : null,
    totalDebt: r2(totalDebt),
    debtToEbitda: ebitda <= 0 ? null : div(totalDebt, ebitda),
    interestCover: div(ebitda, v(cur, "interest")),
    currentRatio: div(currentAssets, currentLiabilities),
    tolTnw: div(outsideLiabilities, v(cur, "equity")),
    dscr: div(cashAccrual, service),
    dscrWithProposed,
    patMarginPct: revenue === 0 ? null : r2((v(cur, "pat") / revenue) * 100),
    exact: { dscrWithProposed: dscrWithProposedExact, debtToEbitda: ebitda <= 0 ? null : totalDebt / ebitda },
  };
}

/**
 * Reads a borrower's statement as CSV: a label column, then one column per fiscal year
 * (header like FY2025), amounts in rupees. Labels are mapped to the standard chart with the
 * borrower's saved mappings; anything unmapped is returned for a person to map.
 */
export function readSpreadCsv(csv: string, mappings: Map<string, string>) {
  const rows = csv.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (rows.length < 2) return { years: [] as { fiscalYear: string; lines: Lines }[], unmapped: [] as string[], problems: ["The file has no rows"] };
  const header = rows[0]!.split(",").map((h) => h.trim());
  const yearCols = header.map((h, i) => ({ h: h.toUpperCase().replace(/\s/g, ""), i })).filter((c) => /^FY\d{4}$/.test(c.h));
  if (yearCols.length === 0) return { years: [], unmapped: [], problems: ["Put fiscal years in the header, like FY2025"] };
  const lines = new Map(yearCols.map((c) => [c.h, {} as Record<string, bigint>]));
  const unmapped = new Set<string>();
  const problems: string[] = [];
  for (const [n, row] of rows.slice(1).entries()) {
    const cells = row.split(",");
    const label = (cells[0] ?? "").trim();
    if (!label) continue;
    const key = mappings.get(label.toLowerCase());
    if (!key) {
      unmapped.add(label);
      continue;
    }
    if (key === "ignore") continue;
    for (const c of yearCols) {
      const raw = (cells[c.i] ?? "").replace(/[₹\s"]/g, "");
      if (raw === "") continue;
      if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) {
        problems.push(`Row ${n + 2}, ${c.h}: "${cells[c.i]}" is not an amount`);
        continue;
      }
      const paise = BigInt(Math.round(Number(raw) * 100));
      const bucket = lines.get(c.h)!;
      bucket[key] = (bucket[key] ?? 0n) + paise; // several borrower lines can map to one standard line
    }
  }
  const years = [...lines.entries()].map(([fiscalYear, l]) => ({ fiscalYear, lines: Object.fromEntries(Object.entries(l).map(([k, x]) => [k, String(x)])) as Lines }));
  return { years, unmapped: [...unmapped], problems };
}
