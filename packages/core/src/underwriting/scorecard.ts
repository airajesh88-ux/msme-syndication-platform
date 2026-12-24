import { z } from "zod";

/**
 * Scorecard rules (a small DSL, SPEC 6.2): each factor reads one metric and awards points by
 * band; grades come from the total. Scorecards live in versioned configuration, so a change goes
 * through maker and checker, and every score records the version used.
 */
export const METRICS = {
  dscrWithProposed: "DSCR with the proposed loan",
  dscr: "DSCR on existing debt",
  debtToEbitda: "Debt to EBITDA",
  interestCover: "Interest cover",
  currentRatio: "Current ratio",
  tolTnw: "Outside liabilities to net worth",
  ebitdaMarginPct: "EBITDA margin (%)",
  revenueGrowthPct: "Revenue growth (%)",
  securityCover: "Security cover",
  vintageYears: "Years in business",
  bureauScore: "Lowest promoter bureau score",
  pillarAverage: "Average pillar rating (1 to 5)",
  gstFilingsOnTime: "GST returns filed on time (of 12)",
  openRedFlags: "Open red flags",
} as const;
export type Metric = keyof typeof METRICS;

const band = z.object({ min: z.number().optional(), max: z.number().optional(), points: z.number() }).strict();
export const scorecardSchema = z
  .object({
    key: z.string().min(2),
    name: z.string().min(3),
    factors: z
      .array(z.object({ metric: z.enum(Object.keys(METRICS) as [Metric, ...Metric[]]), bands: z.array(band).min(1) }).strict())
      .min(1),
    grades: z.array(z.object({ min: z.number(), grade: z.string().min(1) }).strict()).min(1),
  })
  .strict();
export type Scorecard = z.infer<typeof scorecardSchema>;

export function scoreWith(card: Scorecard, inputs: Partial<Record<Metric, number | null>>) {
  const breakdown = card.factors.map((f) => {
    const value = inputs[f.metric];
    if (value === null || value === undefined) return { metric: f.metric, value: null, points: 0, note: "missing" };
    const hit = f.bands.find((b) => (b.min === undefined || value >= b.min) && (b.max === undefined || value < b.max));
    return { metric: f.metric, value, points: hit?.points ?? 0, note: hit ? null : "outside every band" };
  });
  const total = Math.round(breakdown.reduce((a, b) => a + b.points, 0) * 100) / 100;
  const grade = [...card.grades].sort((a, b) => b.min - a.min).find((g) => total >= g.min)?.grade ?? card.grades.at(-1)!.grade;
  return { total, grade, breakdown };
}

/** Champion scorecard used for decisions. */
export const CHAMPION_SCORECARD: Scorecard = {
  key: "msme_v1",
  name: "MSME manufacturing scorecard, version 1",
  factors: [
    { metric: "dscrWithProposed", bands: [{ max: 1.0, points: 0 }, { min: 1.0, max: 1.25, points: 8 }, { min: 1.25, max: 1.5, points: 15 }, { min: 1.5, points: 20 }] },
    { metric: "debtToEbitda", bands: [{ max: 2, points: 15 }, { min: 2, max: 3.5, points: 10 }, { min: 3.5, max: 5, points: 4 }, { min: 5, points: 0 }] },
    { metric: "currentRatio", bands: [{ max: 1, points: 0 }, { min: 1, max: 1.33, points: 6 }, { min: 1.33, points: 10 }] },
    { metric: "securityCover", bands: [{ max: 1, points: 0 }, { min: 1, max: 1.5, points: 8 }, { min: 1.5, points: 15 }] },
    { metric: "vintageYears", bands: [{ max: 3, points: 2 }, { min: 3, max: 7, points: 6 }, { min: 7, points: 10 }] },
    { metric: "bureauScore", bands: [{ max: 650, points: 0 }, { min: 650, max: 720, points: 6 }, { min: 720, points: 10 }] },
    { metric: "pillarAverage", bands: [{ max: 2.5, points: 0 }, { min: 2.5, max: 3.5, points: 6 }, { min: 3.5, points: 10 }] },
    { metric: "openRedFlags", bands: [{ max: 1, points: 10 }, { min: 1, max: 2, points: 4 }, { min: 2, points: 0 }] },
  ],
  grades: [{ min: 80, grade: "A" }, { min: 65, grade: "B" }, { min: 50, grade: "C" }, { min: 0, grade: "D" }],
};

/** Challenger scorecard, run alongside the champion for comparison only. */
export const CHALLENGER_SCORECARD: Scorecard = {
  ...CHAMPION_SCORECARD,
  key: "msme_v2_challenger",
  name: "MSME scorecard, challenger with GST discipline and growth",
  factors: [
    ...CHAMPION_SCORECARD.factors.filter((f) => f.metric !== "pillarAverage"),
    { metric: "gstFilingsOnTime", bands: [{ max: 10, points: 0 }, { min: 10, max: 12, points: 5 }, { min: 12, points: 8 }] },
    { metric: "revenueGrowthPct", bands: [{ max: 0, points: 0 }, { min: 0, max: 40, points: 4 }, { min: 40, points: 1 }] },
  ],
};
