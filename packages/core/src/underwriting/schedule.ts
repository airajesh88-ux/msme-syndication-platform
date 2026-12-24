/**
 * Repayment schedule (role review CR-2): equal monthly principal instalments with interest on the
 * reducing balance, the usual structure for an Indian term loan. Integer paise only (CLAUDE.md rule 5):
 * the principal remainder goes into the last instalment and monthly interest is rounded half up.
 */
export interface ScheduleRow {
  period: number;
  openingPaise: bigint;
  principalPaise: bigint;
  interestPaise: bigint;
  instalmentPaise: bigint;
  closingPaise: bigint;
}

export function repaymentSchedule(input: { amountPaise: bigint; rateBps: number; tenorMonths: number; moratoriumMonths?: number }) {
  const { amountPaise, rateBps, tenorMonths } = input;
  const moratorium = input.moratoriumMonths ?? 0;
  if (amountPaise <= 0n || tenorMonths < 1 || moratorium < 0 || moratorium >= tenorMonths || rateBps < 0) throw new Error("Invalid schedule input");
  const repayingMonths = BigInt(tenorMonths - moratorium);
  const basePrincipal = amountPaise / repayingMonths;
  const rows: ScheduleRow[] = [];
  let opening = amountPaise;
  const divisor = 120_000n; // 12 months × 10,000 basis points
  for (let period = 1; period <= tenorMonths; period++) {
    const interest = (opening * BigInt(rateBps) + divisor / 2n) / divisor;
    const repaying = period > moratorium;
    const principal = !repaying ? 0n : period === tenorMonths ? opening : basePrincipal;
    const closing = opening - principal;
    rows.push({ period, openingPaise: opening, principalPaise: principal, interestPaise: interest, instalmentPaise: principal + interest, closingPaise: closing });
    opening = closing;
  }
  const totals = rows.reduce((t, r) => ({ principalPaise: t.principalPaise + r.principalPaise, interestPaise: t.interestPaise + r.interestPaise }), { principalPaise: 0n, interestPaise: 0n });
  return { rows, totals };
}

/** Yearly totals of a schedule, for the memo and term sheet summaries. */
export function scheduleByYear(rows: ScheduleRow[]) {
  const years: { year: number; principalPaise: bigint; interestPaise: bigint; closingPaise: bigint }[] = [];
  for (const r of rows) {
    const y = Math.ceil(r.period / 12);
    const e = years[y - 1] ?? (years[y - 1] = { year: y, principalPaise: 0n, interestPaise: 0n, closingPaise: 0n });
    e.principalPaise += r.principalPaise;
    e.interestPaise += r.interestPaise;
    e.closingPaise = r.closingPaise;
  }
  return years;
}
