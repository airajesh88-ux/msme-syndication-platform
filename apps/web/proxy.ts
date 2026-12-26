import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge of the app (SPEC 4.1, M1): request ids, nonce-based Content Security Policy,
 * and an Origin check on state-changing API calls (CSRF defence in depth; Better Auth
 * and Next server actions also check the origin).
 */
export function proxy(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isDev = process.env.NODE_ENV !== "production";

  const method = req.method.toUpperCase();
  if (req.nextUrl.pathname.startsWith("/api/") && !req.nextUrl.pathname.startsWith("/api/cron/") && !["GET", "HEAD", "OPTIONS"].includes(method)) {
    const origin = req.headers.get("origin");
    const expected = req.nextUrl.origin;
    const configured = process.env.BETTER_AUTH_URL;
    // Browsers send Origin on these requests; when it is missing, Sec-Fetch-Site still says whether
    // the request came from another site. A non-browser client sends neither and holds no session cookie.
    const site = req.headers.get("sec-fetch-site");
    const crossSite = origin ? origin !== expected && origin !== configured : site !== null && site !== "same-origin" && site !== "none";
    if (crossSite) {
      return new NextResponse(JSON.stringify({ error: "Cross-site request refused" }), { status: 403, headers: { "content-type": "application/json" } });
    }
  }

  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    ...(req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:" ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const headers = new Headers(req.headers);
  headers.set("x-request-id", requestId);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  res.headers.set("x-request-id", requestId);
  return res;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico).*)" }],
};
