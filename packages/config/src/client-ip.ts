/**
 * The caller's IP address, read the same way everywhere (rate limits, lockout records, the admin
 * IP allowlist, audit). A client can put anything in x-forwarded-for, so the left-most entry is
 * never trusted on its own:
 * - On Vercel, the edge sets x-vercel-forwarded-for and x-real-ip itself and overwrites
 *   x-forwarded-for, so those are used first.
 * - Behind other proxies (for example an AWS load balancer, which appends to x-forwarded-for), the
 *   entry added by the nearest trusted proxy is used: TRUSTED_PROXY_HOPS counts from the right
 *   (default 1, one load balancer in front of the app).
 */
export function clientIp(headers: Pick<Headers, "get"> | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (!headers) return null;
  const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
  const vercel = first(headers.get("x-vercel-forwarded-for"));
  if (vercel) return vercel;
  if (env.VERCEL) {
    const real = first(headers.get("x-real-ip"));
    if (real) return real;
  }
  const chain = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (chain.length) {
    const hops = Math.max(1, Number.parseInt(env.TRUSTED_PROXY_HOPS ?? "1", 10) || 1);
    return chain[Math.max(0, chain.length - hops)] ?? null;
  }
  return first(headers.get("x-real-ip"));
}
