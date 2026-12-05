import { NextRequest, NextResponse } from "next/server";
import { serviceClient } from "@/lib/api-auth";
import { customerSafeBlob } from "@/lib/ai-hours";
import { customerChangeOrders } from "@/lib/change-orders";
import { upcomingVisits, type CustomerVisit, type SchedRowForCustomer } from "@/lib/customer-visits";
import { ymdInZone } from "@/lib/dates";
import { isValidTimeZone } from "@/lib/tz";

export const dynamic = "force-dynamic";

/**
 * Public, read-only fetch for the customer-facing /status page.
 *
 * That page is opened by people who are NOT logged in — the status link is
 * texted/emailed to a customer and frequently opened in the Messages app's
 * in-app browser, which carries no app session. A client-side anon read of
 * `jobs` returns nothing in that context, so the page showed "this link is
 * invalid or the job has been removed" for everyone except a logged-in owner
 * on the same browser. We read with the service-role key here instead.
 *
 * Exposure is by design: anyone holding the job's UUID can already view its
 * status (that's the whole point of a shareable status link), and the only
 * destructive action — approving the quote — stays separately token-gated in
 * /api/jobs/approve. We return the full job row (the page parses its rooms
 * blob for the work order / discount / line items) plus a curated set of org
 * branding fields.
 */
export async function GET(req: NextRequest) {
  const id = (req.nextUrl.searchParams.get("id") || "").trim();
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  try {
    const supabase = serviceClient();
    const { data: jobs, error } = await supabase.from("jobs").select("*").eq("id", id).limit(1);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!jobs?.length) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    // Strip internal fields the customer-facing /status page never needs — this
    // endpoint is UNauthenticated (anyone with the job UUID can read it), so
    // don't leak payment-processor ids, the platform fee, or internal attribution.
    const {
      stripe_payment_intent_id: _pi,
      platform_fee_cents: _fee,
      created_by: _cb,
      referrer_tech_id: _ref,
      approved_ip: _ip,
      ...job
    } = jobs[0] as Record<string, unknown>;
    void _pi; void _fee; void _cb; void _ref; void _ip;

    let org = null;
    if (job.org_id) {
      // NOTE: no stripe_account_id here. The status page doesn't need it —
      // /api/checkout resolves the payout account from the job's org server-side
      // (it ignores the body's stripeAccountId), so exposing it only leaks the
      // org's Stripe Connect account id to an unauthenticated caller.
      const { data: orgs } = await supabase
        .from("organizations")
        // markup / tax / trip fee / min hours: the Download PDF re-prices the
        // quote with the SAME cascade QuoteForge used — without them the
        // customer's copy came out under-priced (and a signed copy then
        // flagged a price change that never happened). email/address/license
        // match the header the portal's copy prints. None are sensitive.
        .select("id, name, logo_url, phone, email, address, license_num, default_rate, trade_rates, markup_pct, tax_pct, tax_mode, trip_fee, min_labor_hours, stripe_connected, brand_color, brand_color_2, deposit_pct, quote_valid_days, quote_terms, site_content")
        .eq("id", job.org_id)
        .limit(1);
      // From site_content, only the two policy links the approval page's
      // text-consent box shows (set in Ops → Settings → Branding) — not the
      // rest of the marketing JSON.
      if (orgs?.[0]) {
        const { site_content: sc, ...rest } = orgs[0] as Record<string, unknown>;
        let privacy_url = "", sms_terms_url = "";
        try {
          const c = typeof sc === "string" && sc ? JSON.parse(sc) : {};
          if (typeof c?.privacyUrl === "string" && /^https:\/\//.test(c.privacyUrl)) privacy_url = c.privacyUrl;
          if (typeof c?.smsTermsUrl === "string" && /^https:\/\//.test(c.smsTermsUrl)) sms_terms_url = c.smsTermsUrl;
        } catch { /* malformed site_content — no links */ }
        // Fallback: the platform's own policy pages (both carry the SMS
        // program disclosures) so the consent box never renders without its
        // Privacy/Terms links — A2P reviewers and carriers expect them at the
        // point of collection, and most orgs never set custom URLs.
        if (!privacy_url) privacy_url = "https://www.creedhm.com/privacy";
        if (!sms_terms_url) sms_terms_url = "https://www.creedhm.com/terms";
        // The tip switch, read separately + best-effort so the page still
        // loads for a database that hasn't had the tips migration yet.
        let tips_enabled = false;
        const { data: sw, error: swErr } = await supabase
          .from("organizations").select("tips_enabled").eq("id", job.org_id).maybeSingle();
        if (!swErr && sw) tips_enabled = sw.tips_enabled === true;
        // Card on file: offer "save my card" only when the business turned it
        // on and the job is linked to a customer record to save it on.
        let card_on_file_enabled = false;
        if (job.customer_id) {
          const { data: cof, error: cofErr } = await supabase
            .from("organizations").select("card_on_file_enabled").eq("id", job.org_id).maybeSingle();
          if (!cofErr && cof) card_on_file_enabled = cof.card_on_file_enabled === true;
        }
        // Flat line prices (org default; the quote's own choice wins on the
        // page). Best-effort too: before the flat_pricing migration it's off.
        let flat_pricing = false;
        const { data: fp, error: fpErr } = await supabase
          .from("organizations").select("flat_pricing").eq("id", job.org_id).maybeSingle();
        if (!fpErr && fp) flat_pricing = fp.flat_pricing === true;
        // Card processor (Dejavoo or Stripe), best-effort: before the
        // migration every business is on Stripe. A Dejavoo business can't
        // save cards (that's a Stripe feature).
        let card_processor = "stripe";
        const { data: cp, error: cpErr } = await supabase
          .from("organizations").select("card_processor").eq("id", job.org_id).maybeSingle();
        if (!cpErr && cp?.card_processor === "dejavoo") { card_processor = "dejavoo"; card_on_file_enabled = false; }
        org = { ...rest, privacy_url, sms_terms_url, tips_enabled, card_on_file_enabled, flat_pricing, card_processor };
      }
    }

    // When the crew is coming, from the schedule (the source of truth; the
    // job's own job_date is the day the lead/quote was made). Day + start
    // time only: the note's crew names stay internal. Best-effort: a failure
    // here just means the page shows no visit line.
    let visits: CustomerVisit[] = [];
    if (job.org_id) {
      try {
        const { data: tzRow } = await supabase
          .from("organizations").select("booking_tz").eq("id", job.org_id).maybeSingle();
        const tz = isValidTimeZone(tzRow?.booking_tz) ? (tzRow!.booking_tz as string) : "America/Chicago";
        const { data: rows, error: schedErr } = await supabase
          .from("schedule")
          .select("sched_date, end_date, note, start_time, booking_status")
          .eq("org_id", job.org_id)
          .eq("job_id", id)
          .limit(200);
        if (!schedErr && rows) visits = upcomingVisits(rows as SchedRowForCustomer[], ymdInZone(Date.now(), 0, tz));
      } catch { /* no visit line */ }
    }

    // aiHrs + the consent record's IP are internal — see ai-hours.ts.
    return NextResponse.json({ job: { ...job, rooms: customerChangeOrders(customerSafeBlob(job.rooms)) }, org, visits });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    // eslint-disable-next-line no-console
    console.error("public/job error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
