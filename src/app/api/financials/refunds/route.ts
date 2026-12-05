import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { refundAdjustments } from "@/lib/financials";

export const dynamic = "force-dynamic";

/**
 * GET → { refunds: { [jobId]: dollars } }: what to take off each job's
 * revenue for goodwill / partial refunds (lib/financials refundAdjustments).
 * The payments ledger is service-role only, so Financials, the dashboard and
 * the Ops hub read it through here. Owners / managers of the caller's org.
 */
export async function GET(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  const sb = serviceClient();
  const { data: refundRows, error } = await sb.from("payments").select("job_id")
    .eq("org_id", prof.orgId).eq("kind", "refund").limit(5000);
  // No ledger yet (migration not run) = no refunds known.
  if (error) return NextResponse.json({ refunds: {} });
  const ids = [...new Set((refundRows || []).map((r: { job_id: string | null }) => r.job_id).filter(Boolean) as string[])];
  if (!ids.length) return NextResponse.json({ refunds: {} });
  const [{ data: rows, error: e1 }, { data: jobs, error: e2 }] = await Promise.all([
    sb.from("payments").select("job_id, amount, kind").eq("org_id", prof.orgId).in("job_id", ids),
    sb.from("jobs").select("id, total").eq("org_id", prof.orgId).in("id", ids),
  ]);
  if (e1 || e2) return NextResponse.json({ error: "Could not read refunds" }, { status: 500 });
  const totals = new Map((jobs || []).map((j: { id: string; total: number | null }) => [j.id, Number(j.total) || 0]));
  return NextResponse.json({ refunds: refundAdjustments(rows || [], totals) });
}
