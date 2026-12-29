import { NextRequest, NextResponse } from "next/server";
import { serviceClient } from "@/lib/api-auth";
import { verifyInspectionToken } from "@/lib/job-token";
import { tryReadBlob } from "@/lib/job-blob";

export const dynamic = "force-dynamic";

/**
 * Public read of ONE inspection report for the customer-facing /inspection
 * page. Unlike /api/public/job (open to anyone with the job id), this needs the
 * signed link token: inspection photos are pictures inside someone's home.
 * Returns only the inspection itself plus the business's branding — never the
 * quote, prices, payments or the rest of the job.
 */
export async function GET(req: NextRequest) {
  const id = (req.nextUrl.searchParams.get("id") || "").trim();
  const t = req.nextUrl.searchParams.get("t");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  try {
    if (!verifyInspectionToken(id, t)) return NextResponse.json({ error: "Invalid link" }, { status: 404 });
    const sb = serviceClient();
    const { data: job } = await sb.from("jobs")
      .select("id, org_id, property, client, job_date, created_at, rooms").eq("id", id).maybeSingle();
    const insp = job ? tryReadBlob(job.rooms)?.inspection : null;
    if (!job || !insp) return NextResponse.json({ error: "Not found" }, { status: 404 });

    let org = null;
    if (job.org_id) {
      const { data } = await sb.from("organizations")
        .select("name, logo_url, phone, email, brand_color").eq("id", job.org_id).maybeSingle();
      org = data || null;
    }
    return NextResponse.json({
      inspection: insp,
      job: { id: job.id, property: job.property, client: job.client, date: job.job_date || job.created_at },
      org,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Unknown error" }, { status: 500 });
  }
}
