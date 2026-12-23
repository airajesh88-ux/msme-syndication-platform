import { NextResponse } from "next/server";
import { z } from "zod";
import { stepUpWithTotp } from "@msme/auth";

export async function POST(req: Request) {
  const body = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ ok: false, message: "Enter the 6-digit code from your authenticator app" }, { status: 400 });
  const r = await stepUpWithTotp(req.headers, body.data.code);
  return NextResponse.json(r, { status: r.ok ? 200 : 401 });
}
