import type { LenderProfile } from "../lenders/profile-schema";

/**
 * Security cover for one lender (M8): each collateral the lender accepts counts at its market
 * value less the lender's haircut; types the lender does not accept count for nothing.
 * Cover = haircut value / loan amount, rounded to 2 decimals.
 */
export function securityCover(collaterals: { securityType: string; marketValuePaise: bigint | string }[], profile: Pick<LenderProfile, "security">, loanPaise: bigint | string) {
  const haircuts = new Map(profile.security.map((s) => [s.type as string, s.haircutPct]));
  const lines = collaterals.map((c) => {
    const h = haircuts.get(c.securityType);
    const value = BigInt(c.marketValuePaise);
    const counted = h === undefined ? 0n : (value * BigInt(Math.round((100 - h) * 100))) / 10_000n;
    return { securityType: c.securityType, valuePaise: String(value), haircutPct: h ?? null, countedPaise: String(counted) };
  });
  const counted = lines.reduce((a, l) => a + BigInt(l.countedPaise), 0n);
  const loan = BigInt(loanPaise);
  const cover = loan === 0n ? 0 : Math.round((Number(counted) / Number(loan)) * 100) / 100;
  return { cover, countedPaise: String(counted), lines };
}
