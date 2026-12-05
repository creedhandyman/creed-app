import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { refundableCents, type AttemptRow } from "@/lib/dejavoo-payments";

export const dynamic = "force-dynamic";

/** The Dejavoo card payments on one job (for the job screen's Refund button).
 *  Owner / manager, own business only. Nothing secret: brand, last 4, amounts. */
export async function GET(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  const jobId = req.nextUrl.searchParams.get("jobId") || "";
  if (!jobId) return NextResponse.json({ error: "Missing jobId" }, { status: 400 });
  const { data, error } = await serviceClient().from("payment_attempts")
    .select("reference_id, amount_cents, tip_cents, refunded_cents, status, card_brand, card_last4, paid_at, environment")
    .eq("org_id", prof.orgId!).eq("job_id", jobId).eq("status", "paid")
    .order("paid_at", { ascending: false });
  if (error) return NextResponse.json({ payments: [] });
  const payments = (data as AttemptRow[]).map((a) => ({
    referenceId: a.reference_id,
    amount: a.amount_cents / 100,
    tip: (Number(a.tip_cents) || 0) / 100,
    refunded: (Number(a.refunded_cents) || 0) / 100,
    refundable: refundableCents(a) / 100,
    brand: a.card_brand || "",
    last4: a.card_last4 || "",
    paidAt: a.paid_at || null,
    sandbox: a.environment !== "live",
  }));
  return NextResponse.json({ payments });
}
