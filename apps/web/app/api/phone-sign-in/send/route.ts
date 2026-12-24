import { NextResponse } from "next/server";
import { z } from "zod";
import { PhoneError, sendPhoneSignInCode } from "@msme/auth";

const body = z.object({ phone: z.string().trim().min(10).max(20) });

/** Sends a sign-in code by SMS. The answer is the same whether or not the number has an account. */
export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a 10-digit Indian mobile number" }, { status: 400 });
  try {
    await sendPhoneSignInCode(parsed.data.phone, req.headers);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof PhoneError) return NextResponse.json({ error: e.message }, { status: e.code === "RATE_LIMITED" ? 429 : 400 });
    // Locked or deactivated accounts get the same answer as unknown numbers.
    return NextResponse.json({ ok: true });
  }
}
