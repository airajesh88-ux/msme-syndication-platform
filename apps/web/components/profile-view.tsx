import { DILIGENCE_ITEMS, MEMO_FORMATS, MODEL_FORMATS, REPORTING, SECURITY_TYPES, type LenderProfile } from "@msme/core";
import { fmtPaise } from "./ui";

const list = (xs: string[]) => (xs.length ? xs.join(", ") : "None");

/** A requirement profile laid out for reading. */
export function ProfileView({ profile }: { profile: LenderProfile }) {
  const h = profile.hardLimits;
  const rows: [string, string][] = [
    ["Loan types", list(h.loanTypes)],
    ["Sectors", list(h.sectors)],
    ["Excluded sectors", list(h.excludedSectors)],
    ["States", h.states.length ? h.states.join(", ") : "All of India"],
    ["Ticket size", `${fmtPaise(h.ticketMinPaise)} to ${fmtPaise(h.ticketMaxPaise)}`],
    ["Tenor", `${h.tenorMinMonths} to ${h.tenorMaxMonths} months`],
    ["Minimum turnover", fmtPaise(h.minTurnoverPaise)],
    ["Minimum years in business", String(h.minVintageYears)],
    ["Minimum debt service cover", `${h.minDscr}x`],
    ["Maximum debt to EBITDA", `${h.maxDebtToEbitda}x`],
    ["Minimum security cover", `${h.minSecurityCover}x`],
    ["Minimum promoter bureau score", String(h.minBureauScore)],
    ["Acceptable security (haircut)", profile.security.map((s) => `${SECURITY_TYPES[s.type]} (${s.haircutPct}%)`).join("; ")],
    ["Audited years needed", String(profile.diligence.auditedYears)],
    ["Diligence needed", list(profile.diligence.required.map((k) => DILIGENCE_ITEMS[k as keyof typeof DILIGENCE_ITEMS] ?? k))],
    ["Memo format", MEMO_FORMATS[profile.formats.memo as keyof typeof MEMO_FORMATS] ?? profile.formats.memo],
    ["Financial model format", MODEL_FORMATS[profile.formats.model as keyof typeof MODEL_FORMATS] ?? profile.formats.model],
    ["Reporting", REPORTING[profile.formats.reporting as keyof typeof REPORTING] ?? profile.formats.reporting],
    ["Indicative pricing", `${(profile.pricing.rateMinBps / 100).toFixed(2)}% to ${(profile.pricing.rateMaxBps / 100).toFixed(2)}%`],
  ];
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm md:grid-cols-[16rem_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

const PATH_LABELS: Record<string, string> = {
  "hardLimits.loanTypes": "Loan types", "hardLimits.sectors": "Sectors", "hardLimits.excludedSectors": "Excluded sectors", "hardLimits.states": "States",
  "hardLimits.ticketMinPaise": "Smallest ticket", "hardLimits.ticketMaxPaise": "Largest ticket", "hardLimits.tenorMinMonths": "Shortest tenor (months)", "hardLimits.tenorMaxMonths": "Longest tenor (months)",
  "hardLimits.minTurnoverPaise": "Minimum turnover", "hardLimits.minVintageYears": "Minimum years in business", "hardLimits.minDscr": "Minimum debt service cover", "hardLimits.maxDebtToEbitda": "Maximum debt to EBITDA",
  "hardLimits.minSecurityCover": "Minimum security cover", "hardLimits.minBureauScore": "Minimum bureau score", security: "Acceptable security", "diligence.auditedYears": "Audited years",
  "diligence.required": "Diligence needed", "formats.memo": "Memo format", "formats.model": "Model format", "formats.reporting": "Reporting", "pricing.rateMinBps": "Lowest rate (basis points)", "pricing.rateMaxBps": "Highest rate (basis points)",
};
const show = (path: string, v: unknown) => {
  if (v === undefined) return "not set";
  if (path.endsWith("Paise") && typeof v === "string") return fmtPaise(v);
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" ? `${SECURITY_TYPES[(x as { type: keyof typeof SECURITY_TYPES }).type]} ${(x as { haircutPct: number }).haircutPct}%` : String(x))).join(", ") || "none";
  return String(v);
};

/** What changed between two versions, for the lender and the checker. */
export function ProfileDiff({ diff }: { diff: { path: string; before: unknown; after: unknown }[] }) {
  if (diff.length === 0) return <p className="text-sm text-slate-600">First version: everything is new.</p>;
  return (
    <table>
      <thead><tr><th>Item</th><th>Current</th><th>Proposed</th></tr></thead>
      <tbody>
        {diff.map((d) => (
          <tr key={d.path}><td>{PATH_LABELS[d.path] ?? d.path}</td><td>{show(d.path, d.before)}</td><td className="font-medium">{show(d.path, d.after)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
