import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@msme/db";

export async function GET() {
  try {
    await getDb().execute(sql`select 1`);
    return NextResponse.json({ status: "ok" });
  } catch {
    return NextResponse.json({ status: "degraded" }, { status: 503 });
  }
}
