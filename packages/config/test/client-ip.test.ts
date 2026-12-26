import { describe, expect, it } from "vitest";
import { clientIp } from "../src/client-ip";

const h = (o: Record<string, string>) => new Headers(o);

describe("clientIp", () => {
  it("uses the address Vercel's edge sets, never the client-supplied left-most entry", () => {
    expect(clientIp(h({ "x-vercel-forwarded-for": "198.51.100.7", "x-forwarded-for": "1.2.3.4, 198.51.100.7" }), {})).toBe("198.51.100.7");
    expect(clientIp(h({ "x-real-ip": "198.51.100.8", "x-forwarded-for": "1.2.3.4" }), { VERCEL: "1" })).toBe("198.51.100.8");
  });
  it("behind an appending proxy, takes the entry the trusted proxy added", () => {
    expect(clientIp(h({ "x-forwarded-for": "1.2.3.4, 198.51.100.9" }), {})).toBe("198.51.100.9");
    expect(clientIp(h({ "x-forwarded-for": "1.2.3.4, 198.51.100.9, 10.0.0.2" }), { TRUSTED_PROXY_HOPS: "2" })).toBe("198.51.100.9");
    expect(clientIp(h({ "x-forwarded-for": "198.51.100.10" }), {})).toBe("198.51.100.10");
  });
  it("returns null with no headers", () => {
    expect(clientIp(null)).toBeNull();
    expect(clientIp(h({}), {})).toBeNull();
  });
});
