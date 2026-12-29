import { NextRequest, NextResponse } from "next/server";
import { getAuthedProfile, serviceClient } from "@/lib/api-auth";
import { signInspectionToken } from "@/lib/job-token";
import { tryReadBlob } from "@/lib/job-blob";

export const dynamic = "force-dynamic";

/**
 * POST /api/inspection-link — mint the signed token for a customer-facing
 * inspection report link (/inspection?job=<id>&t=<token>). Only for a job in
 * the caller's own org that actually carries an inspection.
 *
 * Body: { jobId: string }   Returns: { token: string }
 */
export async function POST(req: NextRequest) {
  try {
    const prof = await getAuthedProfile(req);
    if (!prof || !prof.orgId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { jobId } = (await req.json().catch(() => ({}))) as { jobId?: string };
    if (!jobId) return NextResponse.json({ error: "Missing jobId" }, { status: 400 });

    const { data: job } = await serviceClient().from("jobs").select("id, org_id, rooms").eq("id", jobId).maybeSingle();
    if (!job || job.org_id !== prof.orgId) return NextResponse.json({ error: "Job not found" }, { status: 404 });
    if (!tryReadBlob(job.rooms)?.inspection) return NextResponse.json({ error: "This job has no inspection" }, { status: 400 });

    return NextResponse.json({ token: signInspectionToken(jobId) });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unknown error" }, { status: 500 });
  }
}
