import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { DAILY_JOBS, JOBS, runJob } from "@msme/core";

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
    const results = [];
    for (const name of DAILY_JOBS) results.push({ job: name, ...(await runJob(name)) });
    return NextResponse.json({ results }, { status: results.every((r) => r.status === "succeeded") ? 200 : 500 });
  }
  const name = job.replace(/-/g, ".").replace(/\.\./g, "_");
  const key = Object.keys(JOBS).find((k) => k.replace(/_/g, "-").replace(/\./g, "-") === job || k === name);
  if (!key) return NextResponse.json({ error: "Unknown job" }, { status: 404 });
  const r = await runJob(key);
  return NextResponse.json(r, { status: r.status === "succeeded" ? 200 : 500 });
}
