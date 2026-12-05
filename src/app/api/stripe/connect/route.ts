import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { connectPlan } from "@/lib/stripe-connect-plan";

export const dynamic = "force-dynamic";

/**
 * POST /api/stripe/connect
 *
 * Starts Stripe Connect onboarding for the caller's OWN org (OWNER only, like
 * every payout setting; org resolved from the session, not the body). An org
 * that already has a working account is refused; an unfinished one is resumed
 * rather than replaced (lib/stripe-connect-plan.ts). The created account is
 * stamped with metadata.org_id so /api/stripe/callback can verify the returning
 * account genuinely belongs to this org — without that, anyone could rebind a
 * victim org's payout account to an attacker's.
 *
 * Body: { orgName?, email?, returnUrl? }   Returns: { accountId, url }
 */
export async function POST(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  // Managers can't move the business's payouts (2.0 sweep): owner only.
  if (prof.role !== "owner") return NextResponse.json({ error: "Only the owner can connect Stripe payouts" }, { status: 403 });
  const orgId = prof.orgId!;

  try {
    const { orgName, email, returnUrl } = (await req.json().catch(() => ({}))) as {
      orgName?: string;
      email?: string;
      returnUrl?: string;
    };

    const Stripe = (await import("stripe")).default;
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

    const { data: orgRow } = await serviceClient().from("organizations").select("stripe_account_id").eq("id", orgId).maybeSingle();
    const existingId = (orgRow as { stripe_account_id?: string | null } | null)?.stripe_account_id || null;
    let existing: { id: string; charges_enabled?: boolean | null; metadata?: Record<string, string> | null } | null = null;
    if (existingId) {
      try { existing = await stripe.accounts.retrieve(existingId); } catch { existing = null; }
    }
    const plan = connectPlan(orgId, existing);
    if (plan.action === "refuse") {
      return NextResponse.json({ error: "Stripe payouts are already connected for this business" }, { status: 409 });
    }
    const account = plan.action === "resume"
      ? { id: plan.accountId }
      : await stripe.accounts.create({
          type: "standard",
          email: email || prof.email || undefined,
          business_profile: { name: orgName || undefined },
          metadata: { org_id: orgId },
        });

    if (plan.action === "create") {
      // Record the new account server-side. The app can no longer write
      // stripe_account_id itself (a DB trigger blocks it): letting the client
      // set it is what would let anyone repoint an org's payouts.
      const { error: saveErr } = await serviceClient()
        .from("organizations")
        .update({ stripe_account_id: account.id })
        .eq("id", orgId);
      if (saveErr) {
        console.error("[stripe connect] saving account id failed:", saveErr);
        return NextResponse.json({ error: "Couldn't save the Stripe account" }, { status: 500 });
      }
    }

    const origin = returnUrl || req.headers.get("origin") || "http://localhost:3000";
    const accountLink = await stripe.accountLinks.create({
      account: account.id,
      refresh_url: `${origin}/api/stripe/refresh?account_id=${account.id}&org_id=${orgId}`,
      return_url: `${origin}/api/stripe/callback?account_id=${account.id}&org_id=${orgId}`,
      type: "account_onboarding",
    });

    return NextResponse.json({ accountId: account.id, url: accountLink.url });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
