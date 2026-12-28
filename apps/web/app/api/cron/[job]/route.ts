import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { DAILY_JOBS, JOBS, reapStuckJobRuns, runJob } from "@msme/core";

// Vercel stops a function at its time limit; ask for 60 seconds (the most every plan allows) and
// stop starting new jobs well before that, so no job is cut off halfway and left showing "running".
export const maxDuration = 60;
const BUDGET_MS = 40_000;

/** Scheduled jobs (Vercel Cron in the PoC; Inngest later). Protected by CRON_SECRET. */
export async function GET(req: Request, { params }: { params: Promise<{ job: string }> }) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  // Compare fixed-length digests, so neither the comparison time nor an early length check says anything about the secret.
  const digest = (s: string) => createHash("sha256").update(s).digest();
  if (!secret || !timingSafeEqual(digest(auth), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "Not allowed" }, { status: 401 });
  }
  const { job } = await params;
  if (job === "daily") {
    // Vercel Hobby runs cron once a day, so the PoC runs every scheduled control in one call.
    const started = Date.now();
    const reaped = await reapStuckJobRuns();
    const results = [];
    const skipped: string[] = [];
    for (const name of DAILY_JOBS) {
      if (Date.now() - started > BUDGET_MS) {
        skipped.push(name);
        continue;
      }
      results.push({ job: name, ...(await runJob(name)) });
    }
    // Skipped jobs run on the next call (or from Admin > Health); a failed or skipped job marks the run as failed.
    const ok = results.every((r) => r.status === "succeeded") && skipped.length === 0;
    return NextResponse.json({ results, skipped, reaped }, { status: ok ? 200 : 500 });
  }
  const name = job.replace(/-/g, ".").replace(/\.\./g, "_");
  const key = Object.keys(JOBS).find((k) => k.replace(/_/g, "-").replace(/\./g, "-") === job || k === name);
  if (!key) return NextResponse.json({ error: "Unknown job" }, { status: 404 });
  const r = await runJob(key);
  return NextResponse.json(r, { status: r.status === "succeeded" ? 200 : 500 });
}
