import { NextRequest, NextResponse } from "next/server";
import { serviceClient } from "@/lib/api-auth";
import { loadAttempt } from "@/lib/dejavoo-payments";
import { siteOrigin } from "@/lib/site-url";

export const dynamic = "force-dynamic";

/**
 * Where the Hosted Payment Page sends the customer's browser afterwards
 * (returnUrl + failureUrl). iPOSpays may arrive with a GET or a POST carrying
 * the result, so this route only REDIRECTS to /payment/success: the page then
 * asks /api/verify-payment, which re-queries iPOSpays before recording
 * anything. Nothing the browser brings here is trusted.
 */
async function handle(req: NextRequest) {
  const origin = siteOrigin();
  const ref = req.nextUrl.searchParams.get("ref") || "";
  let jobId = "";
  try {
    const a = await loadAttempt(serviceClient(), ref);
    jobId = a?.job_id || "";
  } catch { /* fall through to the generic page */ }
  if (!jobId) return NextResponse.redirect(`${origin}/payment/cancel`, 303);
  return NextResponse.redirect(
    `${origin}/payment/success?job_id=${encodeURIComponent(jobId)}&dv_ref=${encodeURIComponent(ref)}`,
    303,
  );
}

export const GET = handle;
export const POST = handle;
