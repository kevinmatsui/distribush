import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Liveness probe. Returns no data and touches nothing sensitive. */
export function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
