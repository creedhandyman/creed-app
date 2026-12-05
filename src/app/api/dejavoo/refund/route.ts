import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { refundDejavooPayment } from "@/lib/dejavoo-payments";

export const dynamic = "force-dynamic";

/**
 * Refund (or, same day, void) a Dejavoo card payment. Owner / manager of the
 * payment's own business only. Body: { referenceId, amount? } — amount in
 * dollars; absent = everything still refundable. Recorded on the job through
 * recordJobRefund (a paid job whose total is no longer covered goes back to
 * invoiced).
 */
export async function POST(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  const { referenceId, amount } = (await req.json().catch(() => ({}))) as { referenceId?: string; amount?: number | string | null };
  if (!referenceId) return NextResponse.json({ error: "Missing payment" }, { status: 400 });
  let amountCents: number | null = null;
  if (amount !== undefined && amount !== null && amount !== "") {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return NextResponse.json({ error: "Enter an amount to refund" }, { status: 400 });
    amountCents = Math.round(n * 100);
  }
  const r = await refundDejavooPayment(serviceClient(), { orgId: prof.orgId!, referenceId: String(referenceId), amountCents });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r);
}
