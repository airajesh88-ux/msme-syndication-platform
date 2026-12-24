/**
 * Outside data sources (SPEC 8) behind interfaces, with deterministic mocks for the PoC.
 * Mock numbers come from a seed (the GSTIN, CIN or name) so the same borrower always gets the
 * same data, and the GST, Account Aggregator and statement mocks agree with each other.
 */
export class VendorError extends Error {
  constructor(public readonly vendor: string, message: string, public readonly retryable = true) {
    super(message);
    this.name = "VendorError";
  }
}

const seedOf = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1_000_003, 7);
/** A vendor that is "down" for demos and tests: identifiers starting with 99 or names containing "Outage". */
const isOutage = (s: string) => s.startsWith("99") || /outage/i.test(s);

export interface MonthAmount {
  month: string; // YYYY-MM
  paise: string;
}

/** Twelve months ending last month, oldest first. */
export function lastTwelveMonths(now = new Date()): string[] {
  const out: string[] = [];
  for (let i = 12; i >= 1; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** The synthetic monthly sales a seed produces; GST, AA and statement mocks are all built on it. */
export function syntheticMonthlySales(seedText: string, now = new Date()): MonthAmount[] {
  const seed = seedOf(seedText);
  const base = 40_000_000n + BigInt(seed % 60) * 1_000_000n; // ₹4 to ₹10 crore a month, in rupees
  return lastTwelveMonths(now).map((month, i) => {
    const wobble = BigInt(((seed >> (i % 10)) % 21) - 10); // -10% .. +10%
    return { month, paise: String(((base * (100n + wobble)) / 100n) * 100n) };
  });
}

export interface GstMonthlyAdapter {
  readonly name: string;
  monthly(gstin: string): Promise<{ gstin: string; months: MonthAmount[]; filingsOnTime: number }>;
}
export class MockGstMonthlyAdapter implements GstMonthlyAdapter {
  readonly name = "mock-gst";
  async monthly(gstin: string) {
    if (isOutage(gstin)) throw new VendorError(this.name, "GST network did not respond");
    return { gstin, months: syntheticMonthlySales(gstin), filingsOnTime: 10 + (seedOf(gstin) % 3) };
  }
}

export interface McaFiling {
  fiscalYear: string; // FY2024
  revenuePaise: string;
  profitPaise: string;
  netWorthPaise: string;
}
export interface McaAdapter {
  readonly name: string;
  company(input: { cin?: string | null; legalName: string; salesSeed: string }): Promise<{ cin: string | null; status: string; incorporatedOn: string; directors: { name: string; din: string }[]; openCharges: number; filings: McaFiling[] }>;
}
export class MockMcaAdapter implements McaAdapter {
  readonly name = "mock-mca";
  async company(input: { cin?: string | null; legalName: string; salesSeed: string }) {
    if (isOutage(input.cin ?? "") || isOutage(input.legalName)) throw new VendorError(this.name, "MCA portal did not respond");
    const seed = seedOf(input.legalName);
    const annual = syntheticMonthlySales(input.salesSeed).reduce((a, m) => a + BigInt(m.paise), 0n);
    const year = new Date().getUTCFullYear();
    const filings = [0, 1, 2].map((back) => {
      const revenue = (annual * BigInt(100 - back * 8)) / 100n;
      return { fiscalYear: `FY${year - back}`, revenuePaise: String(revenue), profitPaise: String(revenue / 14n), netWorthPaise: String(revenue / 4n) };
    });
    return {
      cin: input.cin ?? null,
      status: "Active",
      incorporatedOn: `${2000 + (seed % 18)}-04-01`,
      directors: [{ name: "Synthetic Director One", din: String(10_000_000 + (seed % 89_999_999)) }, { name: "Synthetic Director Two", din: String(20_000_000 + (seed % 79_999_999)) }],
      openCharges: seed % 3,
      filings,
    };
  }
}

export interface LitigationCase {
  court: string;
  caseType: string;
  status: "pending" | "disposed";
  filedOn: string;
  amountPaise: string | null;
  role: "respondent" | "petitioner";
}
export interface LitigationAdapter {
  readonly name: string;
  cases(input: { legalName: string; pan?: string | null }): Promise<LitigationCase[]>;
}
export class MockLitigationAdapter implements LitigationAdapter {
  readonly name = "mock-litigation";
  async cases(input: { legalName: string }) {
    if (isOutage(input.legalName)) throw new VendorError(this.name, "Litigation search did not respond");
    const seed = seedOf(input.legalName);
    const n = seed % 3;
    return Array.from({ length: n }, (_, i) => ({
      court: i === 0 ? "Commercial Court (synthetic)" : "High Court (synthetic)",
      caseType: i === 0 ? "Recovery suit" : "Cheque bounce (section 138)",
      status: (i === 0 && seed % 2 === 0 ? "pending" : "disposed") as "pending" | "disposed",
      filedOn: `${2019 + i}-0${(i % 9) + 1}-15`,
      amountPaise: String(BigInt(500_000 + (seed % 5_000_000)) * 100n),
      role: (i === 1 ? "petitioner" : "respondent") as "respondent" | "petitioner",
    }));
  }
}

export interface StatementMonth {
  month: string;
  creditsPaise: string;
  debitsPaise: string;
  closingPaise: string;
  bounces: number;
}
export interface AccountAggregatorAdapter {
  readonly name: string;
  statements(input: { salesSeed: string }): Promise<{ accounts: number; months: StatementMonth[] }>;
}
/** Account Aggregator through a partner (decision 2); this mock returns statements built on the same sales. */
export class MockAccountAggregatorAdapter implements AccountAggregatorAdapter {
  readonly name = "mock-account-aggregator";
  async statements(input: { salesSeed: string }) {
    if (isOutage(input.salesSeed)) throw new VendorError(this.name, "Account Aggregator did not respond");
    return { accounts: 2, months: syntheticStatement(input.salesSeed) };
  }
}

/** Bank credits slightly above sales (GST collected on top), debits slightly below. */
export function syntheticStatement(salesSeed: string): StatementMonth[] {
  let balance = 20_000_000n * 100n;
  return syntheticMonthlySales(salesSeed).map((m, i) => {
    const credits = (BigInt(m.paise) * 112n) / 100n;
    const debits = (credits * 97n) / 100n;
    balance += credits - debits;
    return { month: m.month, creditsPaise: String(credits), debitsPaise: String(debits), closingPaise: String(balance), bounces: i === 7 && seedOf(salesSeed) % 5 === 0 ? 1 : 0 };
  });
}

/** A synthetic bank statement as CSV (Date, Narration, Debit, Credit, Balance), in rupees. */
export function syntheticStatementCsv(salesSeed: string): string {
  const rows = ["Date,Narration,Debit,Credit,Balance"];
  for (const m of syntheticStatement(salesSeed)) {
    const credits = BigInt(m.creditsPaise) / 100n;
    const debits = BigInt(m.debitsPaise) / 100n;
    const closing = BigInt(m.closingPaise) / 100n;
    rows.push(`${m.month}-05,Customer receipts (synthetic),,${credits},${closing + debits}`);
    rows.push(`${m.month}-25,Supplier payments (synthetic),${debits},,${closing}`);
  }
  return rows.join("\n");
}

/**
 * Reads a bank statement CSV into monthly totals. Accepts Date, Narration, Debit, Credit, Balance
 * columns in any order (case-insensitive), dates as YYYY-MM-DD or DD/MM/YYYY, amounts in rupees.
 */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export function parseStatementCsv(csv: string): { months: StatementMonth[]; rows: number; problems: string[] } {
  const lines = csv.replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "");
  const problems: string[] = [];
  if (lines.length < 2) return { months: [], rows: 0, problems: ["The file has no transactions"] };
  const header = splitCsv(lines[0]!).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.findIndex((h) => h === name || h.startsWith(name));
  const [iDate, iDebit, iCredit, iBal] = [col("date"), col("debit"), col("credit"), col("balance")];
  if (iDate < 0 || iDebit < 0 || iCredit < 0) return { months: [], rows: 0, problems: ["The file needs Date, Debit and Credit columns"] };
  const money = (s: string | undefined) => {
    const t = (s ?? "").replace(/[₹,\s"]/g, "");
    if (t === "") return 0n;
    if (!/^-?\d+(\.\d{1,2})?$/.test(t)) throw new Error(`"${s}" is not an amount`);
    const [r, p = ""] = t.split(".");
    return BigInt(r!) * 100n + BigInt((p + "00").slice(0, 2)) * (t.startsWith("-") ? -1n : 1n);
  };
  const by = new Map<string, { c: bigint; d: bigint; close: bigint | null }>();
  let rows = 0;
  lines.slice(1).forEach((line, n) => {
    const cells = splitCsv(line);
    const raw = (cells[iDate] ?? "").trim();
    const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(raw) ?? null;
    const m2 = m ? null : /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
    const month = m ? `${m[1]}-${m[2]}` : m2 ? `${m2[3]}-${m2[2]}` : null;
    if (!month) {
      problems.push(`Row ${n + 2}: date "${raw}" not understood`);
      return;
    }
    try {
      const e = by.get(month) ?? { c: 0n, d: 0n, close: null };
      e.c += money(cells[iCredit]);
      e.d += money(cells[iDebit]);
      if (iBal >= 0 && (cells[iBal] ?? "").trim() !== "") e.close = money(cells[iBal]);
      by.set(month, e);
      rows++;
    } catch (err) {
      problems.push(`Row ${n + 2}: ${(err as Error).message}`);
    }
  });
  const months = [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, e]) => ({ month, creditsPaise: String(e.c), debitsPaise: String(e.d), closingPaise: String(e.close ?? 0n), bounces: 0 }));
  return { months, rows, problems };
}
