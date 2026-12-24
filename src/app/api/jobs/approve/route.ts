import { readSentTier, readTierRooms } from "@/lib/quote-blob";
import { NextRequest, NextResponse } from "next/server";
import { TIER_NAME, itemInTier } from "@/lib/tiers";
import { serviceClient } from "@/lib/api-auth";
import { verifyJobToken } from "@/lib/job-token";
import { verifySession, PORTAL_COOKIE_NAME } from "@/lib/portal-session";
import { scopeFingerprint } from "@/lib/approval";
import { applyApproval, approvalBlocker } from "@/lib/approve-job";
import type { Room } from "@/lib/types";
import { applySmsConsent } from "@/lib/sms-consent";
import { recordCustomerSmsConsent } from "@/lib/sms-consent-server";
import { notifyQuoteApproved } from "@/lib/notify-server";
import { tryReadBlob } from "@/lib/job-blob";
import { orgToday } from "@/lib/booking-server";
import { whereBlobIs } from "@/lib/blob-guard";

export const dynamic = "force-dynamic";

/**
 * Customer-side quote approval. The /status page POSTs here when a
 * client either types their name + ticks the authorization box OR
 * submits a canvas signature. Server-side because we want to:
 *   1. Capture the request IP for the audit trail (only the server
 *      sees the real x-forwarded-for chain).
 *   2. Stamp approved_at with the server's clock, not the client's.
 *   3. Auto-promote a "quoted" job to "accepted" atomically.
 *
 * Uses the service-role key so writes succeed regardless of any RLS
 * config — the caller is not authenticated.
 */

interface Body {
  jobId: string;
  /** Server-signed approval token from the /status link (see job-token.ts). */
  token: string;
  signatureType: "typed" | "canvas";
  /** For typed: the customer's typed full name. For canvas: a
   *  base64 data URL of the inked PNG. */
  signatureValue: string;
  /** three-tier: the option the customer picked. When the job's blob
   *  is tiered, this sets the accepted total (from the blob's tierTotals) and
   *  records which tier was chosen. Ignored for non-tiered quotes. */
  tier?: "base" | "better" | "best";
  /** What the customer's /status page was showing when they signed:
   *  scopeFingerprint of its line items + the total it displayed. When sent,
   *  the approval is refused (409, stale) if the quote changed since. Older
   *  page bundles send neither and are accepted as before. */
  scopeFp?: string;
  shownTotal?: number;
  /** The optional text-message consent box on the approval page (unchecked
   *  by default, separate from approving) and the exact wording it showed. */
  smsConsent?: boolean;
  smsConsentText?: string;
}

const trim = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function getClientIp(req: NextRequest): string {
  // x-forwarded-for is a comma-separated list, leftmost is original
  // client. Vercel sets x-real-ip too — fall back to that, then to
  // the request's own remoteAddress equivalent.
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const xri = req.headers.get("x-real-ip");
  if (xri) return xri.trim();
  return "";
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Body;
    const jobId = trim(body.jobId);
    const token = trim(body.token);
    const signatureType = body.signatureType;
    const signatureValue = trim(body.signatureValue);

    if (!jobId || !signatureValue) {
      return NextResponse.json({ error: "Missing jobId or signatureValue" }, { status: 400 });
    }
    if (signatureType !== "typed" && signatureType !== "canvas") {
      return NextResponse.json({ error: "Invalid signatureType" }, { status: 400 });
    }
    // The signature is customer-supplied and prints on the quote PDFs, so
    // hold it to the shapes /status produces: a typed name, or the signature
    // pad's PNG (a few KB — the cap only stops abuse).
    if (signatureType === "typed") {
      if (signatureValue.length > 100 || /[\u0000-\u001f\u007f]/.test(signatureValue) || /^data:/i.test(signatureValue)) {
        return NextResponse.json({ error: "Please type your full name (up to 100 characters)." }, { status: 400 });
      }
    } else if (signatureValue.length > 400_000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(signatureValue)) {
      return NextResponse.json({ error: "That signature couldn't be read — please sign again." }, { status: 400 });
    }
    const supabase = serviceClient();

    // Pull the current job to decide whether to promote status. Only
    // "quoted" rolls forward — re-signing a paid invoice or an
    // already-accepted job shouldn't reset the workflow. org_id/customer_id
    // also feed the portal-session authorization below.
    const { data: jobs, error: getErr } = await supabase
      .from("jobs")
      .select("id, status, client_signature, archived, org_id, customer_id, rooms, total, property, client")
      .eq("id", jobId)
      .limit(1);
    if (getErr) return NextResponse.json({ error: getErr.message }, { status: 500 });
    if (!jobs?.length) return NextResponse.json({ error: "Job not found" }, { status: 404 });
    const job = jobs[0];

    // Authorize the approval — EITHER proof is sufficient:
    //   (1) the server-signed token from the /status link (proves the quote
    //       was actually sent to this customer), OR
    //   (2) a valid portal session that OWNS this job — the same
    //       (customer_id, org_id) rule /api/portal/me uses to decide which
    //       jobs a customer can see. Portal job links are token-less, so this
    //       lets a logged-in portal customer approve their own quote.
    // Without either, someone who merely learns a job id can't forge approval.
    const portalSession = verifySession(req.cookies.get(PORTAL_COOKIE_NAME)?.value);
    const portalOwnsJob =
      !!portalSession &&
      !!job.customer_id &&
      portalSession.customer_id === job.customer_id &&
      portalSession.org_id === job.org_id;
    if (!verifyJobToken(jobId, token) && !portalOwnsJob) {
      return NextResponse.json(
        { error: "This approval link is invalid or expired — please ask for a new link." },
        { status: 403 },
      );
    }

    // Already signed (locked), a lead (nothing quoted), or archived.
    const blocked = approvalBlocker(job);
    if (blocked) return NextResponse.json({ error: blocked.error, already: blocked.already }, { status: blocked.status });

    // Stale page: the customer approves what THEIR page showed. If the owner
    // revised the quote after it loaded, refuse — /status reloads — instead
    // of recording an approval of scope or a price they never saw.
    const shownFp = typeof body.scopeFp === "string" ? body.scopeFp : "";
    const shownTotal =
      typeof body.shownTotal === "number" && Number.isFinite(body.shownTotal) ? body.shownTotal : null;
    if (shownFp || shownTotal !== null) {
      const current: Record<string, unknown> | null = tryReadBlob(job.rooms);
      const tt = current?.tierTotals as Record<string, number> | undefined;
      const t = body.tier;
      const expectedTotal =
        current?.tieredQuote === true && tt && (t === "base" || t === "better" || t === "best") && typeof tt[t] === "number"
          ? tt[t]
          : Number(job.total) || 0;
      const fpNow = scopeFingerprint(Array.isArray(current?.rooms) ? (current!.rooms as Room[]) : []);
      // Sent as one tier since this page loaded (it offered another one).
      const sentNow = readSentTier(current);
      if ((shownFp && shownFp !== fpNow) || (shownTotal !== null && Math.abs(shownTotal - expectedTotal) > 0.01) || (sentNow && t !== sentNow)) {
        return NextResponse.json(
          { error: "This quote was updated after you opened it — reloading so you can review the latest version.", stale: true },
          { status: 409 },
        );
      }
    }

    const ip = getClientIp(req);
    const nowIso = new Date().toISOString();
    // The business's time zone, so the signed date is ITS calendar day (the
    // server's clock is UTC). Best-effort: unknown = the old reading.
    const tz = await orgToday(supabase, job.org_id).then((o) => o.tz, () => null);

    // Lock the job to what was approved (status, picked option's price +
    // work order, approval record) — shared with owner-recorded approvals.
    const tier = body.tier === "base" || body.tier === "better" || body.tier === "best" ? body.tier : null;
    if (tier) {
      const b = tryReadBlob(job.rooms);
      const lines = readTierRooms<Room>(b).flatMap((r) => r?.items || []);
      if (b?.tieredQuote === true && lines.length && !lines.some((it) => itemInTier(it, tier))) {
        return NextResponse.json({ error: "That option has no work in it. Please pick another option.", stale: true }, { status: 409 });
      }
    }
    // The patch for a given copy of the job (the approval goes on ITS blob).
    const build = (row: typeof job) => {
      const built = applyApproval(row, { signature: signatureValue, tier, nowIso, via: "online", ip, tz });
      if (built.blob) {
        // Text-message consent from the approval page's optional box — kept
        // with the job as proof of opt-in (sms-consent.ts). Unchecked never
        // revokes an earlier website opt-in.
        if (typeof body.smsConsent === "boolean") {
          applySmsConsent(built.blob, {
            granted: body.smsConsent,
            at: nowIso,
            source: "quote approval page",
            text: trim(body.smsConsentText),
            ip,
          });
        }
        built.patch.rooms = JSON.stringify(built.blob);
      }
      return built;
    };
    // Only while still unsigned: two people approving at once (portal + the
    // texted link) used to both get 200, last write winning, two alerts.
    // And only over the blob as it was read: an office save landing in
    // between was overwritten by the approval's copy (2.0 roadmap). Then the
    // approval is re-applied on the fresh copy, once.
    // "Still unsigned" = the blank signature we READ: NULL or "" (the app
    // saves new jobs with ""; every unsigned job in prod has it). Matching
    // only NULL refused every such approval as "already approved" (Deborah,
    // job b7c9cccc, 2026-12-11).
    // The blob filter is only sent while it fits in a request URL
    // (lib/blob-guard.ts): a big quote sent it whole and Supabase refused the
    // write, so the customer could never sign it (2026-12-20).
    const write = (row: typeof job, patch: Record<string, unknown>) => {
      const sig = row.client_signature as string | null | undefined;
      const base = supabase.from("jobs").update(patch).eq("id", jobId);
      const q = sig == null ? base.is("client_signature", null) : base.eq("client_signature", sig);
      return whereBlobIs(q, row.rooms).select("id");
    };
    let built = build(job);
    let { data: updated, error: updErr } = await write(job, built.patch);
    if (!updErr && !updated?.length) {
      const { data: again } = await supabase.from("jobs")
        .select("id, status, client_signature, archived, org_id, customer_id, rooms, total, property, client")
        .eq("id", jobId).limit(1);
      const fresh = again?.[0];
      if (fresh && !fresh.client_signature && !approvalBlocker(fresh)) {
        built = build(fresh);
        ({ data: updated, error: updErr } = await write(fresh, built.patch));
      }
    }
    const { patch, approval } = built;
    if (updErr) {
      // The most likely failure is a missing approved_at / approved_ip
      // column. Surface a helpful hint so Bernard knows to run the
      // schema migration.
      return NextResponse.json(
        { error: `${updErr.message}${updErr.message.includes("approved_") ? " — has the schema migration been run? See CLAUDE.md." : ""}` },
        { status: 500 }
      );
    }

    if (!updated?.length) {
      return NextResponse.json({ error: "This quote has already been approved.", already: true }, { status: 409 });
    }

    // A "yes" in the approval page's text box also goes on the customer, so
    // it covers their other jobs (an unchecked box never revokes).
    if (body.smsConsent === true && job.customer_id) {
      await recordCustomerSmsConsent(supabase, job.customer_id, job.org_id, {
        granted: true,
        at: nowIso,
        source: "quote approval page",
        text: trim(body.smsConsentText),
        ip,
        jobId,
      }, "form");
    }

    // Tell the owner — first approval only (quoted → accepted), never on a
    // re-sign of an already-accepted job.
    if (patch.status === "accepted") {
      let option: string | null = null;
      const b = tryReadBlob(patch.rooms);
      const tk = b?.acceptedTier as string | undefined;
      if (b?.tieredQuote && (tk === "base" || tk === "better" || tk === "best")) option = TIER_NAME[tk];
      await notifyQuoteApproved(supabase, {
        jobId,
        orgId: job.org_id,
        total: Number(patch.total ?? job.total) || 0,
        property: job.property,
        client: job.client,
        option,
      });
    }

    // `approval` lets the /status page fold the record into its local copy of
    // the job, so a PDF downloaded right after signing prints the approval.
    // `total` = what was approved (the picked option + approved change
    // orders), so the page's deposit / balance match the server's.
    return NextResponse.json({ ok: true, status: patch.status || job.status, approval, total: Number(patch.total ?? job.total) || 0 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    // eslint-disable-next-line no-console
    console.error("approve error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
