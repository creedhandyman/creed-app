import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";
import { readAll } from "@/lib/big-reads";

export const dynamic = "force-dynamic";

// Length-independent constant-time compare (hash both, then timing-safe eq).
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export async function POST(req: NextRequest) {
  try {
    const { password } = await req.json();

    // Admin password MUST be set in Vercel env — no hardcoded default (fail closed).
    const adminPw = process.env.ADMIN_PASSWORD;
    if (!adminPw || typeof password !== "string" || !safeEqual(password, adminPw)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Fetch all data
    const [
      { data: orgs },
      { data: profiles },
      { data: jobs },
      { data: reviews },
      { data: payments },
    ] = await Promise.all([
      supabase.from("organizations").select("id, name, created_at, subscription_status, plan, stripe_connected, trial_start, site_slug"),
      supabase.from("profiles").select("id, name, email, role, org_id, created_at"),
      readAll((a, b) => supabase.from("jobs").select("id, status, total, created_at, org_id").order("id").range(a, b)),
      supabase.from("reviews").select("id, rating, created_at, org_id"),
      // The ledger records the platform fee Stripe actually took on each charge
      // (application_fee_amount: 0.5% on Solo/Crew, capped $100/org/month, 0 on Pro).
      readAll((a, b) => supabase.from("payments").select("platform_fee_cents").order("id").range(a, b)),
    ]);

    const allOrgs = orgs || [];
    const allProfiles = profiles || [];
    const allJobs = jobs || [];
    const allReviews = reviews || [];

    // Total counts
    const totalOrgs = allOrgs.length;
    const totalUsers = allProfiles.length;
    const totalJobs = allJobs.length;
    const totalReviews = allReviews.length;

    // Revenue potential
    const totalQuoteValue = allJobs.reduce((s, j) => s + (j.total || 0), 0);
    const paidJobs = allJobs.filter((j) => j.status === "paid");
    const totalRevenue = paidJobs.reduce((s, j) => s + (j.total || 0), 0);
    // Real fees collected (payments ledger), not an estimate off job totals.
    const platformFees = (payments || []).reduce((s, p) => s + (Number(p.platform_fee_cents) || 0), 0) / 100;

    // Subscription stats
    const activeSubscriptions = allOrgs.filter((o) => o.subscription_status === "active").length;
    const trialOrgs = allOrgs.filter((o) => o.subscription_status === "trial" || !o.subscription_status).length;
    const stripeConnected = allOrgs.filter((o) => o.stripe_connected).length;
    const withSites = allOrgs.filter((o) => o.site_slug).length;

    // Signups per day (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const recentSignups: Record<string, number> = {};
    allProfiles.forEach((p) => {
      if (!p.created_at) return;
      const d = p.created_at.split("T")[0];
      if (new Date(d) >= thirtyDaysAgo) {
        recentSignups[d] = (recentSignups[d] || 0) + 1;
      }
    });

    // Jobs per day (last 30 days)
    const recentJobs: Record<string, number> = {};
    allJobs.forEach((j) => {
      if (!j.created_at) return;
      const d = j.created_at.split("T")[0];
      if (new Date(d) >= thirtyDaysAgo) {
        recentJobs[d] = (recentJobs[d] || 0) + 1;
      }
    });

    // Org details
    const orgDetails = allOrgs.map((o) => ({
      name: o.name,
      created: o.created_at?.split("T")[0] || "",
      users: allProfiles.filter((p) => p.org_id === o.id).length,
      jobs: allJobs.filter((j) => j.org_id === o.id).length,
      reviews: allReviews.filter((r) => r.org_id === o.id).length,
      revenue: allJobs.filter((j) => j.org_id === o.id && j.status === "paid").reduce((s, j) => s + (j.total || 0), 0),
      status: o.subscription_status || "trial",
      plan: o.plan || "—",
      stripe: !!o.stripe_connected,
      site: o.site_slug || "",
    }));

    return NextResponse.json({
      totalOrgs,
      totalUsers,
      totalJobs,
      totalReviews,
      totalQuoteValue,
      totalRevenue,
      platformFees,
      activeSubscriptions,
      trialOrgs,
      stripeConnected,
      withSites,
      recentSignups,
      recentJobs,
      orgDetails,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
