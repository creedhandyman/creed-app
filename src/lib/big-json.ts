import { gzipSync } from "zlib";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/** Vercel refuses a function's answer over 4.5 MB. Past this size the JSON is
 *  sent compressed, which makes job data roughly ten times smaller. */
const COMPRESS_OVER = 1_000_000;

/** NextResponse.json for an answer that grows with the customer's job list. */
export function bigJson(req: NextRequest, body: unknown): NextResponse {
  const text = JSON.stringify(body);
  if (text.length < COMPRESS_OVER || !/\bgzip\b/.test(req.headers.get("accept-encoding") || "")) {
    return new NextResponse(text, { headers: { "Content-Type": "application/json" } });
  }
  return new NextResponse(new Uint8Array(gzipSync(text)), {
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", Vary: "Accept-Encoding" },
  });
}
