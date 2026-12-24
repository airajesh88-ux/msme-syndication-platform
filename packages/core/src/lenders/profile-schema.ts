import { z } from "zod";

/**
 * A lender's requirement profile (module 3, SPEC 6.4). Hard limits remove the lender from
 * matching; security haircuts feed the security cover calculation; diligence standards become
 * gap-analysis tasks; formats pick the memo and model templates. Money in integer paise.
 */
const paise = z.string().regex(/^\d+$/, "Amount in paise, digits only");

export const SECURITY_TYPES = {
  land_building: "Land and buildings",
  plant_machinery: "Plant and machinery",
  stock_debtors: "Stock and receivables",
  fixed_deposit: "Fixed deposit lien",
  personal_guarantee: "Personal guarantee of promoters",
  corporate_guarantee: "Corporate guarantee",
} as const;
export type SecurityType = keyof typeof SECURITY_TYPES;

export const DILIGENCE_ITEMS = {
  stock_audit: "Stock audit",
  valuation_report: "Independent valuation report",
  legal_title_report: "Legal title and search report",
  technical_report: "Technical or project viability report",
  field_visit: "Field visit to the plant",
  cma_data: "CMA data (credit monitoring arrangement)",
  insurance: "Insurance of the assets charged",
} as const;

export const MEMO_FORMATS = { arranger_standard: "Arranger's standard memo", bank_format: "Bank format (sections in the bank's order)", nbfc_short: "Short NBFC note" } as const;
export const MODEL_FORMATS = { cma: "CMA format", arranger_model: "Arranger's financial model" } as const;
export const REPORTING = { monthly: "Monthly", quarterly: "Quarterly", half_yearly: "Half-yearly" } as const;

export const lenderProfileSchema = z
  .object({
    hardLimits: z
      .object({
        loanTypes: z.array(z.string().min(2)).min(1, "Pick at least one loan type"),
        sectors: z.array(z.string().min(2)).min(1, "Pick at least one sector"),
        excludedSectors: z.array(z.string().min(2)).default([]),
        states: z.array(z.string().min(2)).default([]), // empty = all of India
        ticketMinPaise: paise,
        ticketMaxPaise: paise,
        tenorMinMonths: z.number().int().min(1).max(360),
        tenorMaxMonths: z.number().int().min(1).max(360),
        minTurnoverPaise: paise,
        minVintageYears: z.number().min(0).max(50),
        minDscr: z.number().min(0).max(10),
        maxDebtToEbitda: z.number().min(0).max(20),
        minSecurityCover: z.number().min(0).max(10),
        minBureauScore: z.number().int().min(300).max(900),
      })
      .strict(),
    security: z
      .array(z.object({ type: z.enum(Object.keys(SECURITY_TYPES) as [SecurityType, ...SecurityType[]]), haircutPct: z.number().min(0).max(100) }).strict())
      .min(1, "List at least one acceptable kind of security"),
    diligence: z
      .object({
        auditedYears: z.number().int().min(1).max(5),
        required: z.array(z.enum(Object.keys(DILIGENCE_ITEMS) as [string, ...string[]])).default([]),
      })
      .strict(),
    formats: z
      .object({
        memo: z.enum(Object.keys(MEMO_FORMATS) as [string, ...string[]]),
        model: z.enum(Object.keys(MODEL_FORMATS) as [string, ...string[]]),
        reporting: z.enum(Object.keys(REPORTING) as [string, ...string[]]),
      })
      .strict(),
    pricing: z
      .object({ rateMinBps: z.number().int().min(0).max(5000), rateMaxBps: z.number().int().min(0).max(5000) })
      .strict(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (BigInt(p.hardLimits.ticketMinPaise) > BigInt(p.hardLimits.ticketMaxPaise)) ctx.addIssue({ code: "custom", path: ["hardLimits", "ticketMaxPaise"], message: "The largest ticket must be at least the smallest ticket" });
    if (p.hardLimits.tenorMinMonths > p.hardLimits.tenorMaxMonths) ctx.addIssue({ code: "custom", path: ["hardLimits", "tenorMaxMonths"], message: "The longest tenor must be at least the shortest" });
    if (p.pricing.rateMinBps > p.pricing.rateMaxBps) ctx.addIssue({ code: "custom", path: ["pricing", "rateMaxBps"], message: "The highest rate must be at least the lowest" });
    const overlap = p.hardLimits.sectors.filter((s) => p.hardLimits.excludedSectors.includes(s));
    if (overlap.length) ctx.addIssue({ code: "custom", path: ["hardLimits", "excludedSectors"], message: `A sector cannot be both accepted and excluded: ${overlap.join(", ")}` });
    const types = p.security.map((s) => s.type);
    if (new Set(types).size !== types.length) ctx.addIssue({ code: "custom", path: ["security"], message: "List each kind of security once" });
  });

export type LenderProfile = z.infer<typeof lenderProfileSchema>;

/** Rupees crore to paise: 1 crore = 10,000,000 rupees = 1,000,000,000 paise. */
const crore = (n: number) => String(BigInt(Math.round(n * 100)) * 10_000_000n);

/** Starting point for a new lender's first profile (configurable as lenders.profile_template). */
export const PROFILE_TEMPLATE: LenderProfile = {
  hardLimits: {
    loanTypes: ["Term loan", "Working capital", "Machinery finance"],
    sectors: ["Auto components", "Castings and forgings", "Engineering", "Food processing", "Textiles"],
    excludedSectors: [],
    states: [],
    ticketMinPaise: crore(2),
    ticketMaxPaise: crore(50),
    tenorMinMonths: 12,
    tenorMaxMonths: 84,
    minTurnoverPaise: crore(10),
    minVintageYears: 3,
    minDscr: 1.25,
    maxDebtToEbitda: 4,
    minSecurityCover: 1.25,
    minBureauScore: 700,
  },
  security: [
    { type: "land_building", haircutPct: 30 },
    { type: "plant_machinery", haircutPct: 40 },
    { type: "stock_debtors", haircutPct: 25 },
    { type: "fixed_deposit", haircutPct: 0 },
  ],
  diligence: { auditedYears: 3, required: ["valuation_report", "legal_title_report", "field_visit", "insurance"] },
  formats: { memo: "arranger_standard", model: "cma", reporting: "quarterly" },
  pricing: { rateMinBps: 950, rateMaxBps: 1350 },
};

/** Lists what changed between two profile versions, for the version history and the checker. */
export function diffProfiles(before: unknown, after: unknown, path = ""): { path: string; before: unknown; after: unknown }[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const isObj = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (isObj(before) && isObj(after)) {
    const keys = new Set([...Object.keys(before as object), ...Object.keys(after as object)]);
    return [...keys].flatMap((k) => diffProfiles((before as Record<string, unknown>)[k], (after as Record<string, unknown>)[k], path ? `${path}.${k}` : k));
  }
  return [{ path, before, after }];
}
