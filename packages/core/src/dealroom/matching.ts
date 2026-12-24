import type { LenderProfile } from "../lenders/profile-schema";

/**
 * Fit score for a lender that passed the hard filters (SPEC 6.4), out of 100, with a reason for
 * every part so the ranking can be explained: pricing 30, debt service headroom 25, security
 * headroom 20, ticket fit 15, earlier appetite 10.
 */
export function fitScore(input: {
  profile: LenderProfile;
  amountPaise: bigint | string;
  proposedRatePct: number;
  dscr: number | null;
  cover: number | null;
  sector: string | null;
  pastCommitmentsInSector: number;
}) {
  const reasons: { part: string; points: number; max: number; text: string }[] = [];
  const p = input.profile;
  const rate = Math.round(input.proposedRatePct * 100);
  let pricing = 0;
  if (rate >= p.pricing.rateMinBps && rate <= p.pricing.rateMaxBps) pricing = 30;
  else {
    const gap = rate < p.pricing.rateMinBps ? p.pricing.rateMinBps - rate : rate - p.pricing.rateMaxBps;
    pricing = Math.max(0, 30 - Math.round(gap / 10));
  }
  reasons.push({ part: "pricing", points: pricing, max: 30, text: `Prices ${p.pricing.rateMinBps / 100}% to ${p.pricing.rateMaxBps / 100}%; the deal assumes ${input.proposedRatePct}%` });
  let dscr = 0;
  if (input.dscr !== null) dscr = Math.max(0, Math.min(25, Math.round(((input.dscr - p.hardLimits.minDscr) / p.hardLimits.minDscr) * 100)));
  reasons.push({ part: "dscr", points: dscr, max: 25, text: input.dscr === null ? "DSCR not worked out yet" : `DSCR ${input.dscr}x against its minimum of ${p.hardLimits.minDscr}x` });
  let cover = 0;
  if (input.cover !== null) cover = Math.max(0, Math.min(20, Math.round(((input.cover - p.hardLimits.minSecurityCover) / Math.max(p.hardLimits.minSecurityCover, 0.01)) * 40)));
  reasons.push({ part: "cover", points: cover, max: 20, text: input.cover === null ? "No collateral recorded yet" : `Security cover ${input.cover}x after its haircuts, against ${p.hardLimits.minSecurityCover}x` });
  const min = Number(BigInt(p.hardLimits.ticketMinPaise));
  const max = Number(BigInt(p.hardLimits.ticketMaxPaise));
  const amt = Number(BigInt(input.amountPaise));
  const mid = (min + max) / 2;
  const half = Math.max((max - min) / 2, 1);
  const ticket = Math.max(0, Math.round(15 * (1 - Math.abs(amt - mid) / half)));
  reasons.push({ part: "ticket", points: ticket, max: 15, text: `Ticket ₹${Math.round(min / 1e7) / 100} to ₹${Math.round(max / 1e7) / 100} crore` });
  const appetite = Math.min(10, input.pastCommitmentsInSector * 5);
  reasons.push({ part: "appetite", points: appetite, max: 10, text: input.pastCommitmentsInSector ? `${input.pastCommitmentsInSector} earlier commitment(s) in ${input.sector}` : "No earlier commitments in this sector" });
  return { score: reasons.reduce((a, r) => a + r.points, 0), reasons };
}

/** Round a rupee amount into a band so the teaser does not give the exact figure away. */
export function band(rupees: number | null, unit = "crore") {
  if (rupees === null) return "not available";
  const cr = rupees / 1e7;
  const edges = [5, 10, 25, 50, 100, 250, 500, 1000];
  let lo = 0;
  for (const e of edges) {
    if (cr < e) return `₹${lo} to ₹${e} ${unit}`;
    lo = e;
  }
  return `above ₹${lo} ${unit}`;
}
