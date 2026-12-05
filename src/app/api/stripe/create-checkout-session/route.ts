import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthedProfile } from "@/lib/api-auth";
import { orgTrialEnd } from "@/lib/trial";
import { LIVE_SUB_STATUSES } from "@/lib/stripe-subscription";

export const dynamic = "force-dynamic";

/**
 * POST /api/stripe/create-checkout-session
 *
 * Starts a Stripe Checkout Session for the new-customer signup flow.
 * The org row already exists at this point (created by /signup); we
 * look up or create the Stripe Customer, then hand off to Stripe with
 * whatever is LEFT of the org's free trial (TRIAL_DAYS from signup) as the
 * subscription's trial — subscribing early never shortens it, and
 * subscribing after it ended doesn't grant a second one.
 *
 * Body: { orgId: string, plan: "solo" | "crew" | "pro", returnUrl?: string }
 * Returns: { url: string } — redirect target the client opens.
 *
 * Env: STRIPE_SECRET_KEY, STRIPE_PRICE_SOLO, STRIPE_PRICE_CREW, STRIPE_PRICE_PRO
 */
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

type Plan = "solo" | "crew" | "pro";

const PRICE_ENV: Record<Plan, string> = {
  solo: "STRIPE_PRICE_SOLO",
  crew: "STRIPE_PRICE_CREW",
  pro:  "STRIPE_PRICE_PRO",
};

export async function POST(req: NextRequest) {
  try {
    // Owner/manager session required; the org is taken from the session, not the
    // body, so a caller can only start checkout for their OWN org.
    const prof = await getAuthedProfile(req);
    if (!prof || !prof.orgId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (prof.role !== "owner" && prof.role !== "manager") {
      return NextResponse.json({ error: "Only the owner or a manager can subscribe" }, { status: 403 });
    }
    const orgId = prof.orgId;

    const { plan, returnUrl } = (await req.json()) as {
      plan?: Plan;
      returnUrl?: string;
    };

    if (!plan || !(plan in PRICE_ENV)) {
      return NextResponse.json({ error: "Invalid plan" }, { status: 400 });
    }
    const priceId = process.env[PRICE_ENV[plan]];
    if (!priceId) {
      console.error(`[checkout] missing env ${PRICE_ENV[plan]}`);
      return NextResponse.json(
        { error: "That plan can't be purchased right now — please contact support." },
        { status: 500 },
      );
    }

    const Stripe = (await import("stripe")).default;
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

    // Fetch the org so we can attach name + email to the Stripe Customer
    // and reuse an existing stripe_customer_id if one is already on file.
    const { data: org, error: orgErr } = await supabase
      .from("organizations")
      .select("id, name, email, stripe_customer_id, stripe_subscription_id, trial_start, trial_ends_at")
      .eq("id", orgId)
      .single();

    if (orgErr || !org) {
      return NextResponse.json({ error: "Org not found" }, { status: 404 });
    }

    // Already subscribed (trialing with a card, active, past due): a second
    // checkout would start a second subscription and bill twice. Manage it in
    // the billing portal instead.
    if (org.stripe_subscription_id) {
      try {
        const existing = await stripe.subscriptions.retrieve(org.stripe_subscription_id);
        if (LIVE_SUB_STATUSES.includes(existing.status)) {
          return NextResponse.json(
            { error: "You already have a subscription. Manage it in Ops → Billing.", code: "already_subscribed" },
            { status: 409 },
          );
        }
      } catch { /* gone in Stripe: let them subscribe */ }
    }

    let customerId = org.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: org.email || undefined,
        name: org.name || undefined,
        metadata: { org_id: orgId },
      });
      customerId = customer.id;
      await supabase
        .from("organizations")
        .update({ stripe_customer_id: customerId })
        .eq("id", orgId);
    }

    // Stripe needs trial_end ≥ 48h out; with less left, bill from today.
    // Includes free time from a timed promo code, so subscribing early keeps it.
    const trialEnd = orgTrialEnd(org);
    const keepTrial = trialEnd.getTime() - Date.now() > 48 * 60 * 60 * 1000;

    const origin = returnUrl || req.headers.get("origin") || "https://www.creedhm.com";

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      // The card is collected HERE, when they choose to subscribe — the
      // free trial itself never needed one.
      payment_method_collection: "always",
      subscription_data: {
        ...(keepTrial ? { trial_end: Math.floor(trialEnd.getTime() / 1000) } : {}),
        metadata: { org_id: orgId, plan },
      },
      // Stripe-recommended toggle: lets the customer remove and re-add
      // the discount field even if no promo code applied, which makes
      // upgrading from /pricing's referral codes cleaner later.
      allow_promotion_codes: true,
      // Mirror the metadata on the session itself so the
      // `checkout.session.completed` webhook can still recover org_id
      // even if the subscription metadata round-trip lags.
      metadata: { org_id: orgId, plan },
      success_url: `${origin}/onboarding/done?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/onboarding?step=plan&plan=${plan}`,
    });

    if (!session.url) {
      return NextResponse.json({ error: "Stripe did not return a checkout URL" }, { status: 502 });
    }

    return NextResponse.json({ url: session.url });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
