/** Shared by the walkthrough and the load test: a cookie-keeping HTTP client and TOTP codes. */
import { createHmac } from "node:crypto";

export const BASE = process.env.BASE_URL ?? "http://localhost:3000";

export function b32(s: string) {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) bits += a.indexOf(ch).toString(2).padStart(5, "0");
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totp(secret: string, at = Date.now()) {
  const c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac("sha1", b32(secret)).update(c).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

export class Client {
  jar = new Map<string, string>();
  constructor(public ip: string) {}
  async req(path: string, init: { method?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = { origin: BASE, "x-forwarded-for": this.ip, "user-agent": process.env.CLIENT_NAME ?? "walkthrough" };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const t0 = performance.now();
    const res = await fetch(BASE + path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "manual",
    });
    const text = await res.text();
    const ms = Math.round(performance.now() - t0);
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [k, ...v] = pair!.split("=");
      const val = v.join("=");
      if (!val || /max-age=0/i.test(c)) this.jar.delete(k!.trim());
      else this.jar.set(k!.trim(), val);
    }
    return { status: res.status, location: res.headers.get("location"), text, ms };
  }
}
