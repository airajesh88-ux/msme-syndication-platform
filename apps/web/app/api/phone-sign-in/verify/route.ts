import { NextResponse } from "next/server";
import { z } from "zod";
import { PhoneError, verifyPhoneSignIn } from "@msme/auth";

const body = z.object({ phone: z.string().trim().min(10).max(20), otp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") });

/** Checks the SMS code and starts the session (the cookie comes from the auth library's own response). */
export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter your number and the 6-digit code" }, { status: 400 });
  try {
    const res = await verifyPhoneSignIn(parsed.data.phone, parsed.data.otp, req.headers);
    const out = NextResponse.json({ ok: true });
    for (const c of res.headers.getSetCookie()) out.headers.append("set-cookie", c);
    return out;
  } catch (e) {
    const status = e instanceof PhoneError && e.code === "RATE_LIMITED" ? 429 : 400;
    return NextResponse.json({ error: e instanceof PhoneError ? e.message : "That code is not right, or it has expired" }, { status });
  }
}
