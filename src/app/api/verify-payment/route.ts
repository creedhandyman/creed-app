import { NextRequest, NextResponse } from "next/server";
import { serviceClient } from "@/lib/api-auth";
import { fulfillJobPayment, isBankPaymentPending, paymentFromCheckoutSession } from "@/lib/payment-fulfillment";
import { stripeExcessRefunder } from "@/lib/stripe-refund";
import { signJobToken } from "@/lib/job-token";
import { siteOrigin } from "@/lib/site-url";
import { isWorkDone } from "@/lib/payment-success-copy";
import { confirmDejavooAttempt, loadAttempt } from "@/lib/dejavoo-payments";

export const dynamic = "force-dynamic";

// The fulfillment (ledger, review request, owner alert) lives in
// src/lib/payment-fulfillment.ts fulfillJobPayment so the Stripe webhook
// reuses it (a lost /payment/success redirect must not drop the payment).

// Server-side payment verification: the success page passes ?session_id=<stripe session>
// and we confirm with Stripe that the session is actually paid before flipping the job
// status. Previously the success page flipped status client-side from the URL's job_id,
// which meant any visitor to /payment/success?job_id=X could mark X as paid without paying.
export async function POST(req: NextRequest) {
  try {
    const { sessionId, jobId, dvRef } = await req.json();
    if (dvRef && jobId) return verifyDejavoo(String(dvRef), String(jobId));
    if (!sessionId || !jobId) {
      return NextResponse.json({ error: "Missing sessionId or jobId" }, { status: 400 });
    }

    const Stripe = (await import("stripe")).default;
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

    // Expand payment_intent so we can record its id for refund tracking.
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["payment_intent"],
    });

    // Bank transfer (ACH): the checkout finished but the money takes a few
    // business days to clear. Not an error, and nothing to record yet — the
    // webhook records it on checkout.session.async_payment_succeeded. Only for
    // a session made for THIS job, and only while it's still clearing: a failed
    // bank payment falls through to "Payment not completed" below.
    if (isBankPaymentPending(session) && session.metadata?.job_id === jobId) {
      const pay = paymentFromCheckoutSession(session);
      return NextResponse.json({
        ok: true,
        pending: true,
        paidNow: pay.paidNow,
        tipPaid: pay.tipCents / 100,
        ...(await successExtras(jobId, pay.orgId)),
      });
    }

    if (session.payment_status !== "paid") {
      return NextResponse.json(
        { error: "Payment not completed", status: session.payment_status },
        { status: 402 }
      );
    }

    // The session MUST carry the job_id we created it with, and it must match
    // the job the caller claims. Requiring PRESENCE matters: without it, any
    // unrelated paid session (e.g. a subscription checkout) could be replayed
    // to mark an arbitrary job paid.
    const sessionJobId = session.metadata?.job_id;
    if (!sessionJobId || sessionJobId !== jobId) {
      return NextResponse.json({ error: "Session does not match this job" }, { status: 400 });
    }

    // Use service role so the update bypasses RLS (the customer isn't logged in).
    const supabase = serviceClient();

    // Confirm the job exists and, when the session carries an org_id, that it
    // matches the job's org — then record (scoped by org), schedule the review
    // once settled and alert owners once per charge (fulfillJobPayment).
    const pay = paymentFromCheckoutSession(session);
    let fulfilled;
    try {
      fulfilled = await fulfillJobPayment(supabase, {
        jobId,
        expectOrgId: pay.orgId,
        sessionId,
        paymentIntentId: pay.paymentIntentId,
        paidNow: pay.paidNow,
        platformFeeCents: pay.platformFeeCents,
        kind: pay.kind,
        tipCents: pay.tipCents,
        source: "verify-payment",
        refundExcess: stripeExcessRefunder(stripe),
      });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
    if (!fulfilled.ok) {
      return fulfilled.reason === "org_mismatch"
        ? NextResponse.json({ error: "Session/job org mismatch" }, { status: 400 })
        : NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    const { result, orgId } = fulfilled;
    const paidNow = pay.paidNow;

    const extras = await successExtras(jobId, orgId);
    return NextResponse.json({ ok: true, ...result, paidNow, tipPaid: pay.tipCents / 100, ...extras });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("verify-payment error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * The Dejavoo return page: the same answer shape as a Stripe session, but
 * confirmed by re-asking iPOSpays (lib/dejavoo-payments.ts). The reference
 * must belong to the job the page names. Not yet paid on iPOSpays' side →
 * 409 + retry (the page asks again a few times); declined / cancelled → 402.
 */
async function verifyDejavoo(ref: string, jobId: string) {
  const supabase = serviceClient();
  const attempt = await loadAttempt(supabase, ref);
  if (!attempt || attempt.job_id !== jobId) {
    return NextResponse.json({ error: "Payment does not match this job" }, { status: 400 });
  }
  let r;
  try {
    r = await confirmDejavooAttempt(supabase, ref, { source: "verify-payment", attempt });
  } catch (e) {
    console.error("verify-payment (dejavoo):", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Couldn't record the payment — please contact the business." }, { status: 500 });
  }
  if (r.state === "paid") {
    const extras = await successExtras(jobId, r.orgId);
    return NextResponse.json({ ok: true, ...r.result, paidNow: r.paidNow, tipPaid: r.tipPaid, ...extras });
  }
  if (r.state === "pending" || r.state === "unavailable") {
    return NextResponse.json({ error: "Still confirming your payment — check your job page in a minute.", retry: true }, { status: 409 });
  }
  if (r.state === "declined" || r.state === "cancelled") {
    return NextResponse.json({ error: "Payment not completed", status: r.state }, { status: 402 });
  }
  return NextResponse.json({ error: "We couldn't confirm this payment. Please contact the business." }, { status: 400 });
}

/**
 * For the success page: who was paid (their branding, not Creed's), a way back
 * to the job page, and whether the work is finished (so a balance left on a
 * done job reads as due now rather than "when the work is complete").
 * Best-effort — never fails a verified payment.
 */
async function successExtras(jobId: string, orgId: string | null) {
  const supabase = serviceClient();
  let business: { name?: string; logo_url?: string | null; brand_color?: string | null } | null = null;
  let statusUrl: string | null = null;
  let workDone = false;
  let jobOrgId = orgId;
  try {
    const { data: j } = await supabase.from("jobs").select("status, org_id").eq("id", jobId).maybeSingle();
    workDone = isWorkDone(j?.status);
    // The job's own org wins: the branding shown is always the job's business.
    jobOrgId = j?.org_id || jobOrgId || null;
  } catch { /* */ }
  if (jobOrgId) {
    try {
      const { data: org } = await supabase
        .from("organizations").select("name, logo_url, brand_color").eq("id", jobOrgId).maybeSingle();
      business = org || null;
    } catch { /* */ }
  }
  try {
    statusUrl = `${siteOrigin()}/status?job=${jobId}&t=${encodeURIComponent(signJobToken(jobId))}`;
  } catch { /* PORTAL_SESSION_SECRET unset */ }
  return { business, statusUrl, workDone };
}
