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
  const exact = loan === 0n ? 0 : Number(counted) / Number(loan);
  const cover = Math.round(exact * 100) / 100;
  // `cover` is for screens; checks use `exactCover`, so a cover just under the minimum is not rounded up to pass.
  return { cover, exactCover: exact, countedPaise: String(counted), lines };
}
