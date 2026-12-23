import { createHash } from "node:crypto";

/** Password rules (SPEC 5.2): 12+ characters and not a known breached password. */
const COMMON = new Set([
  "password1234", "123456789012", "qwertyuiopas", "passwordpassword", "iloveyou1234", "welcome12345",
  "admin1234567", "letmein12345", "changeme1234", "password@123", "Password@123", "india1234567",
]);

export function passwordProblems(pw: string, ctx: { email?: string; name?: string } = {}): string[] {
  const problems: string[] = [];
  if (pw.length < 12) problems.push("Use at least 12 characters");
  if (pw.length > 128) problems.push("Use at most 128 characters");
  if (COMMON.has(pw) || COMMON.has(pw.toLowerCase())) problems.push("This password is too common");
  const local = ctx.email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && pw.toLowerCase().includes(local)) problems.push("Do not include your email name");
  if (/^(.)\1+$/.test(pw)) problems.push("Do not repeat one character");
  return problems;
}

/** k-anonymity check against Have I Been Pwned (only the first 5 hash characters leave the server). */
export async function isBreachedPassword(pw: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const sha1 = createHash("sha1").update(pw).digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, { headers: { "Add-Padding": "true" }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false;
    const text = await res.text();
    return text.split("\n").some((line) => {
      const [s, count] = line.trim().split(":");
      return s === suffix && Number(count) > 0;
    });
  } catch {
    // Fail open on network errors; the length and common-password rules still apply.
    return false;
  }
}
