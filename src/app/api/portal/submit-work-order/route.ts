import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifySession, PORTAL_COOKIE_NAME } from "@/lib/portal-session";
import { ymdInZone } from "@/lib/dates";
import { isSupabaseStorageUrl } from "@/lib/api-auth";
import { dispatchNotifications, resolveRecipients } from "@/lib/notify-server";
import { readBlob } from "@/lib/job-blob";
import { siteOrigin } from "@/lib/site-url";

export const dynamic = "force-dynamic";

/**
 * POST /api/portal/submit-work-order
 *
 * The portal's "Request work" CTA submits here. We mirror the public
 * /api/leads flow — insert a Job with status="lead" — but everything
 * is keyed off the cookie session, so the customer never has to
 * re-enter their name/phone/email and can't submit on someone else's
 * behalf.
 *
 * The work-order is linked to one of the customer's existing addresses
 * (the dropdown on the form is populated from /api/portal/me's
 * addresses, all of which already share customer_id). We re-validate
 * the address belongs to the session's customer before inserting so a
 * tampered request can't attach a job to someone else's address.
 *
 * Lead description and uploaded photos go into the rooms JSON under
 * the same `leadDescription` / `leadPhotos` keys that /api/leads uses,
 * so Bernard's existing surfaces (Quests "leads" tab, Jobs list)
 * render portal submissions identically. The owner gets the same "New lead"
 * alert as from the website form.
 */

/** The same request again within this long is a resend, not a second job. */
const RESEND_MS = 10 * 60 * 1000;

interface Body {
  addressId?: string;
  description: string;
  photos?: string[];
}

export async function POST(req: NextRequest) {
  const cookie = req.cookies.get(PORTAL_COOKIE_NAME)?.value;
  const session = verifySession(cookie);
  if (!session) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  try {
    const body = (await req.json()) as Body;
    const description = (body.description || "").trim();
    const addressId = (body.addressId || "").trim() || null;
    const photos = Array.isArray(body.photos)
      ? body.photos.filter((p) => typeof p === "string" && p.length <= 600 && !/["'<>\s]/.test(p) && isSupabaseStorageUrl(p)).slice(0, 12)
      : [];
    if (!description) {
      return NextResponse.json({ error: "Describe what you need done" }, { status: 400 });
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );

    // Re-fetch the customer (for name) and validate the address.
    const { data: customers, error: cErr } = await supabase
      .from("customers")
      .select("id, name, phone, email")
      .eq("id", session.customer_id)
      .eq("org_id", session.org_id)
      .limit(1);
    if (cErr || !customers?.length) {
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    }
    const customer = customers[0];

    let address: {
      id: string;
      street: string | null;
      city: string | null;
      state: string | null;
      zip: string | null;
      label: string | null;
    } | null = null;
    if (addressId) {
      const { data: addrs, error: aErr } = await supabase
        .from("addresses")
        .select("id, street, city, state, zip, label, customer_id, org_id")
        .eq("id", addressId)
        .limit(1);
      if (aErr) return NextResponse.json({ error: aErr.message }, { status: 500 });
      const a = addrs?.[0];
      if (!a || a.customer_id !== session.customer_id || a.org_id !== session.org_id) {
        return NextResponse.json({ error: "Address not found" }, { status: 404 });
      }
      address = a;
    }

    const addressLine = address
      ? [address.street, address.city, address.state, address.zip].filter(Boolean).join(", ") ||
        address.label ||
        "(address pending)"
      : "(no specific address)";

    // The answer to the first try got lost and the customer tapped Send again:
    // it's already saved, so say so instead of making a second request.
    const { data: recent } = await supabase
      .from("jobs")
      .select("id, rooms, address_id")
      .eq("org_id", session.org_id)
      .eq("customer_id", session.customer_id)
      .eq("status", "lead")
      .gte("created_at", new Date(Date.now() - RESEND_MS).toISOString())
      .limit(20);
    const resent = (recent || []).some((r) => {
      const b = readBlob(r.rooms) as { leadDescription?: unknown; leadPhotos?: unknown };
      return b?.leadDescription === description
        && (r.address_id || null) === (address?.id || null)
        && JSON.stringify(b?.leadPhotos || []) === JSON.stringify(photos);
    });
    if (resent) return NextResponse.json({ ok: true });

    const today = ymdInZone(Date.now()); // the business's date, not UTC's
    const { data: made, error: jobErr } = await supabase.from("jobs").insert({
      org_id: session.org_id,
      property: addressLine,
      client: customer.name,
      customer_id: session.customer_id,
      address_id: address?.id || null,
      job_date: today,
      rooms: JSON.stringify({
        leadDescription: description,
        leadPhotos: photos,
        leadSource: "portal",
      }),
      total: 0,
      total_labor: 0,
      total_mat: 0,
      total_hrs: 0,
      status: "lead",
      created_by: customer.name,
    }).select("id").single();
    if (jobErr) {
      return NextResponse.json({ error: jobErr.message }, { status: 500 });
    }

    // Best-effort: never fail the request over an alert (same as lead-intake.ts).
    try {
      const recipients = await resolveRecipients(supabase, session.org_id, { managers: true, event: "leads" });
      if (recipients.length) {
        const origin = siteOrigin();
        const summary = description.length > 90 ? `${description.slice(0, 90)}…` : description;
        await dispatchNotifications(supabase, {
          orgId: session.org_id, type: "new_lead", title: "New work request",
          body: `${customer.name} · ${address ? addressLine : summary}`,
          jobId: made?.id as string,
          smsBody: `New work request: ${customer.name}${customer.phone ? ` (${customer.phone})` : ""} — ${summary}.${origin ? ` ${origin}` : ""}`,
          recipients,
        });
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("portal request notify failed (request still saved):", e);
    }

    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    // eslint-disable-next-line no-console
    console.error("portal/submit-work-order error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
