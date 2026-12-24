import type { NextConfig } from "next";

const config: NextConfig = {
  // Standalone output builds a small Docker image (infra/Dockerfile); Vercel ignores it.
  output: "standalone",
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname,
  transpilePackages: ["@msme/adapters", "@msme/audit", "@msme/auth", "@msme/authz", "@msme/config", "@msme/core", "@msme/db"],
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  typedRoutes: false,
  // Document uploads are capped at 4 MB in the service (Vercel's request limit is 4.5 MB).
  experimental: { serverActions: { bodySizeLimit: "5mb" } },
  async headers() {
    // Static security headers; the nonce-based CSP is set per request in proxy.ts.
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default config;
