import { SECURITY_TYPES, type LenderProfile, type SecurityType } from "@msme/core";

const num = (fd: FormData, k: string) => Number(String(fd.get(k) ?? "").trim());
/** ₹ crore (decimals allowed) to integer paise as a string. */
export const croreToPaise = (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return "x";
  return String(BigInt(Math.round(n * 100)) * 10_000_000n);
};
export const paiseToCrore = (p: string) => (Number(BigInt(p) / 100_000n) / 100).toString();

/** Reads the profile form into a profile object; the service validates it. */
export function formToProfile(fd: FormData): LenderProfile {
  const all = (k: string) => fd.getAll(k).map(String).filter(Boolean);
  const security = (Object.keys(SECURITY_TYPES) as SecurityType[])
    .filter((t) => String(fd.get(`haircut_${t}`) ?? "").trim() !== "")
    .map((t) => ({ type: t, haircutPct: num(fd, `haircut_${t}`) }));
  return {
    hardLimits: {
      loanTypes: all("loanTypes"),
      sectors: all("sectors"),
      excludedSectors: all("excludedSectors"),
      states: String(fd.get("states") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      ticketMinPaise: croreToPaise(String(fd.get("ticketMinCr"))),
      ticketMaxPaise: croreToPaise(String(fd.get("ticketMaxCr"))),
      tenorMinMonths: num(fd, "tenorMin"),
      tenorMaxMonths: num(fd, "tenorMax"),
      minTurnoverPaise: croreToPaise(String(fd.get("minTurnoverCr"))),
      minVintageYears: num(fd, "minVintage"),
      minDscr: num(fd, "minDscr"),
      maxDebtToEbitda: num(fd, "maxDebtToEbitda"),
      minSecurityCover: num(fd, "minCover"),
      minBureauScore: num(fd, "minBureau"),
    },
    security,
    diligence: { auditedYears: num(fd, "auditedYears"), required: all("diligence") },
    formats: { memo: String(fd.get("memo")), model: String(fd.get("model")), reporting: String(fd.get("reporting")) },
    pricing: { rateMinBps: Math.round(num(fd, "rateMin") * 100), rateMaxBps: Math.round(num(fd, "rateMax") * 100) },
  };
}
