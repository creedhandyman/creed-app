/**
 * Dejavoo card payments, end to end, on top of the shared payment path:
 *
 *   startDejavooCheckout  /api/checkout, for a business with Dejavoo on: a
 *                         payment_attempts row (our reference, the job, the
 *                         amount, a hashed per-link callback secret) + a Hosted
 *                         Payment Page link. Older pending links for the job
 *                         are cancelled first, so two can't both be paid.
 *   confirmDejavooAttempt the callback AND the return page: asks iPOSpays
 *                         (queryPaymentStatus) and trusts only that answer —
 *                         paid, our reference, our amount — then records through
 *                         fulfillJobPayment with ledger key "dv_<reference>"
 *                         (UNIQUE), so it lands once however often it runs.
 *   cancelPendingLinks    a job paid another way / a newer link.
 *   refundDejavooPayment  void while the batch is open, else refund, by RRN;
 *                         recorded through recordJobRefund.
 *
 * iPOSpays calls go through lib/dejavoo.ts; credentials through
 * lib/processor-creds.ts. Every function takes `fetchImpl` for the tests.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import {
  cancelLink, checkPaid, createPayLink, DejavooError, followUpReference,
  newReferenceId, queryStatus, transact, type FetchLike,
} from "./dejavoo";
import {
  activeDejavoo, credsFromRow, hppToken, loadProcessorRow, type DejavooCreds,
} from "./processor-creds";
import { fulfillJobPayment, recordJobRefund, type RecordPaymentResult } from "./payment-fulfillment";
import { usd } from "@/lib/money";

/** The ledger key of a Dejavoo charge (payments.stripe_session_id). */
export const ledgerKey = (ref: string) => `dv_${ref}`;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Does a callback's secret match the one we gave this link? */
export function callbackSecretOk(secret: string | null | undefined, hash: string | null | undefined): boolean {
  if (!secret || !hash) return false;
  return safeEqualHex(sha256(secret.replace(/^Bearer\s+/i, "").trim()), hash);
}

export interface AttemptRow {
  id?: string;
  reference_id: string;
  org_id: string;
  job_id: string;
  environment?: string | null;
  amount_cents: number;
  tip_cents?: number | null;
  kind?: string | null;
  callback_secret_hash?: string | null;
  hpp_token?: string | null;
  pay_url?: string | null;
  status: string;
  status_message?: string | null;
  processor_txn_id?: string | null;
  processor_rrn?: string | null;
  card_brand?: string | null;
  card_last4?: string | null;
  refunded_cents?: number | null;
  refund_count?: number | null;
  refund_lock_until?: string | null;
  created_at?: string | null;
  paid_at?: string | null;
}

// ── Start ───────────────────────────────────────────────────────────────────

export interface StartInput {
  creds: DejavooCreds;
  job: { id: string; org_id: string; client?: string | null; property?: string | null };
  org: { name?: string | null; logo_url?: string | null; brand_color?: string | null };
  amountCents: number;
  tipCents: number;
  kind: string;
  /** The app's own origin (callback + return go to our server). */
  origin: string;
  /** Where Cancel on the payment page goes (the customer's job page). */
  cancelUrl: string;
  integrationType: number;
  fetchImpl?: FetchLike;
  now?: number;
}

export async function startDejavooCheckout(supabase: SupabaseClient, p: StartInput): Promise<{ url: string; referenceId: string }> {
  // One live link per job: an older one (another device, an earlier tap, a
  // different amount) is cancelled so both can't be paid.
  await cancelPendingLinks(supabase, p.job.id, { creds: p.creds, fetchImpl: p.fetchImpl });

  const referenceId = newReferenceId();
  const secret = randomBytes(24).toString("hex"); // 48 chars; iPOSpays allows 50
  const now = p.now ?? Date.now();
  const { error: insErr } = await supabase.from("payment_attempts").insert({
    reference_id: referenceId,
    org_id: p.job.org_id,
    job_id: p.job.id,
    processor: "dejavoo",
    environment: p.creds.env,
    amount_cents: p.amountCents,
    tip_cents: p.tipCents,
    kind: p.kind,
    callback_secret_hash: sha256(secret),
    status: "pending",
    expires_at: new Date(now + 24 * 3600_000).toISOString(),
  });
  if (insErr) throw new Error(`payment_attempts insert failed: ${insErr.message}`);

  const token = await hppToken(supabase, p.creds, { fetchImpl: p.fetchImpl, now });
  // iPOSpays appends its result as "?…" even to a URL that already has a query,
  // gluing it onto the last value. A throwaway last param takes the hit.
  const ret = `${p.origin}/api/dejavoo/return?ref=${referenceId}&src=dv`;
  const cancelUrl = p.cancelUrl && `${p.cancelUrl}${p.cancelUrl.includes("?") ? "&" : "?"}src=dv`;
  const where = [p.job.property, p.job.client].filter(Boolean).join(" · ");
  let link;
  try {
    link = await createPayLink({
      env: p.creds.env,
      token,
      tpn: p.creds.tpn,
      referenceId,
      amountCents: p.amountCents,
      tipCents: p.tipCents,
      expiryDays: 1,
      integrationType: p.integrationType,
      postApi: `${p.origin}/api/dejavoo/callback`,
      authHeader: secret,
      returnUrl: ret,
      failureUrl: ret,
      cancelUrl,
      merchantName: p.org.name || "",
      logoUrl: p.org.logo_url || null,
      themeColor: p.org.brand_color || null,
      description: where ? `Payment for ${where}` : "",
      fetchImpl: p.fetchImpl,
    });
  } catch (e) {
    await supabase.from("payment_attempts")
      .update({ status: "failed", status_message: e instanceof Error ? e.message.slice(0, 200) : "link failed" })
      .eq("reference_id", referenceId);
    throw e;
  }
  await supabase.from("payment_attempts")
    .update({ hpp_token: link.hppToken, pay_url: link.url })
    .eq("reference_id", referenceId);
  return { url: link.url, referenceId };
}

// ── Confirm ─────────────────────────────────────────────────────────────────

export type ConfirmResult =
  | { state: "paid"; jobId: string; orgId: string; paidNow: number; tipPaid: number; result: RecordPaymentResult }
  | { state: "pending" | "declined" | "cancelled" | "mismatch" | "not_found" | "unavailable"; jobId?: string; orgId?: string; message: string };

export async function loadAttempt(supabase: SupabaseClient, ref: string): Promise<AttemptRow | null> {
  if (!/^[A-Za-z0-9]{1,42}$/.test(ref)) return null;
  const { data, error } = await supabase.from("payment_attempts").select("*").eq("reference_id", ref).maybeSingle();
  if (error || !data) return null;
  return data as AttemptRow;
}

/**
 * Record a Dejavoo payment if — and only if — iPOSpays says it is paid. Safe
 * to call any number of times from the callback, the return page and a retry.
 * fulfillJobPayment errors propagate (the caller answers 500 so a callback is
 * retried).
 */
export async function confirmDejavooAttempt(
  supabase: SupabaseClient,
  ref: string,
  opts: { source: string; fetchImpl?: FetchLike; attempt?: AttemptRow | null },
): Promise<ConfirmResult> {
  const a = opts.attempt ?? (await loadAttempt(supabase, ref));
  if (!a) return { state: "not_found", message: "no such payment" };
  const ids = { jobId: a.job_id, orgId: a.org_id };

  let jobCents = a.amount_cents;
  let tipCents = Math.max(0, Number(a.tip_cents) || 0);
  if (a.status !== "paid") {
    if (a.status === "cancelled") return { state: "cancelled", ...ids, message: a.status_message || "cancelled" };
    const creds = credsFromRow(await loadProcessorRow(supabase, a.org_id));
    if (!creds) return { state: "unavailable", ...ids, message: "card processor not set up" };
    let check;
    try {
      const s = await queryStatus({ env: creds.env, ecomToken: creds.ecomToken, tpn: creds.tpn, referenceId: a.reference_id, fetchImpl: opts.fetchImpl });
      check = checkPaid(s, { referenceId: a.reference_id, amountCents: a.amount_cents });
    } catch (e) {
      console.error(`[${opts.source}] status query failed:`, e instanceof Error ? e.message : e);
      return { state: "unavailable", ...ids, message: "couldn't reach the card processor" };
    }
    if (!check.ok) {
      if (check.reason !== "pending") {
        if (check.reason === "mismatch") console.error(`[${opts.source}] ${a.reference_id} NOT recorded: ${check.message}`);
        // Only a still-pending attempt changes (a paid one never goes back).
        await supabase.from("payment_attempts")
          .update({ status: check.reason === "cancelled" ? "cancelled" : "failed", status_message: check.message.slice(0, 200) })
          .eq("reference_id", a.reference_id).eq("status", "pending");
      }
      return { state: check.reason, ...ids, message: check.message };
    }
    jobCents = check.jobCents;
    tipCents = check.tipCents;
    // Record FIRST, then mark the attempt: a crash in between leaves it
    // pending and the next call records it (idempotently) again.
    const fulfilled = await fulfillJobPayment(supabase, {
      jobId: a.job_id,
      expectOrgId: a.org_id,
      sessionId: ledgerKey(a.reference_id),
      paymentIntentId: null,
      paidNow: jobCents / 100,
      platformFeeCents: 0,
      kind: a.kind || "payment",
      tipCents,
      source: opts.source,
    });
    if (!fulfilled.ok) return { state: "not_found", ...ids, message: fulfilled.reason };
    await supabase.from("payment_attempts").update({
      status: "paid",
      status_message: null,
      processor_txn_id: check.transactionId,
      processor_rrn: check.rrn,
      card_brand: check.brand || null,
      card_last4: check.last4 || null,
      tip_cents: tipCents,
      paid_at: new Date().toISOString(),
    }).eq("reference_id", a.reference_id);
    return { state: "paid", ...ids, paidNow: jobCents / 100, tipPaid: tipCents / 100, result: fulfilled.result };
  }

  // Already recorded: read the job's figures back (no second alert — the
  // ledger insert is a duplicate).
  const fulfilled = await fulfillJobPayment(supabase, {
    jobId: a.job_id, expectOrgId: a.org_id, sessionId: ledgerKey(a.reference_id), paymentIntentId: null,
    paidNow: jobCents / 100, platformFeeCents: 0, kind: a.kind || "payment", tipCents, source: opts.source,
  });
  if (!fulfilled.ok) return { state: "not_found", ...ids, message: fulfilled.reason };
  return { state: "paid", ...ids, paidNow: jobCents / 100, tipPaid: tipCents / 100, result: fulfilled.result };
}

// ── Cancel ──────────────────────────────────────────────────────────────────

/**
 * Cancel every still-pending pay link for a job (best effort; never throws).
 * A link iPOSpays won't cancel may have just been paid, so it is confirmed
 * instead (recorded if it was). No table / no credentials = nothing to do.
 */
export async function cancelPendingLinks(
  supabase: SupabaseClient,
  jobId: string,
  opts: { creds?: DejavooCreds | null; orgId?: string; fetchImpl?: FetchLike } = {},
): Promise<void> {
  try {
    const { data, error } = await supabase.from("payment_attempts")
      .select("*").eq("job_id", jobId).eq("status", "pending");
    if (error || !data?.length) return;
    const rows = data as AttemptRow[];
    const creds = opts.creds ?? credsFromRow(await loadProcessorRow(supabase, rows[0].org_id));
    for (const a of rows) {
      let cancelled = false;
      if (creds && a.hpp_token) {
        try { cancelled = await cancelLink({ env: creds.env, hppToken: a.hpp_token, fetchImpl: opts.fetchImpl }); }
        catch (e) { console.error("[dejavoo] cancel failed:", e instanceof Error ? e.message : e); }
      }
      if (!a.hpp_token) cancelled = true; // the link was never handed out
      if (cancelled) {
        await supabase.from("payment_attempts")
          .update({ status: "cancelled", status_message: "replaced or paid another way" })
          .eq("reference_id", a.reference_id).eq("status", "pending");
      } else {
        await confirmDejavooAttempt(supabase, a.reference_id, { source: "dejavoo-cancel", fetchImpl: opts.fetchImpl, attempt: a })
          .catch((e) => console.error("[dejavoo] confirm-on-cancel failed:", e instanceof Error ? e.message : e));
      }
    }
  } catch (e) {
    console.error("[dejavoo] cancelPendingLinks:", e instanceof Error ? e.message : e);
  }
}

/** Cancel a job's pending Dejavoo links when it is paid some other way. Cheap
 *  no-op for a business without Dejavoo (or before the migration). */
export async function cancelLinksAfterOtherPayment(supabase: SupabaseClient, orgId: string, jobId: string): Promise<void> {
  const creds = await activeDejavoo(supabase, orgId).catch(() => null);
  if (!creds) return;
  await cancelPendingLinks(supabase, jobId, { creds });
}

// ── Refund / void ───────────────────────────────────────────────────────────

export type RefundOutcome =
  | { ok: true; method: "void" | "refund"; refundedCents: number; totalRefundedCents: number; jobId: string; amountPaid: number | null; reverted: boolean }
  | { ok: false; status: number; error: string };

/** What can still be refunded on a paid attempt, in cents (job + tip). */
export const refundableCents = (a: Pick<AttemptRow, "amount_cents" | "tip_cents" | "refunded_cents">) =>
  Math.max(0, a.amount_cents + Math.max(0, Number(a.tip_cents) || 0) - Math.max(0, Number(a.refunded_cents) || 0));

export async function refundDejavooPayment(
  supabase: SupabaseClient,
  p: { orgId: string; referenceId: string; amountCents?: number | null; fetchImpl?: FetchLike; now?: number },
): Promise<RefundOutcome> {
  const a = await loadAttempt(supabase, p.referenceId);
  if (!a || a.org_id !== p.orgId) return { ok: false, status: 404, error: "Payment not found" };
  if (a.status !== "paid" || !a.processor_rrn) return { ok: false, status: 400, error: "Only a completed card payment can be refunded" };
  const chargeCents = a.amount_cents + Math.max(0, Number(a.tip_cents) || 0);
  const left = refundableCents(a);
  if (left <= 0) return { ok: false, status: 400, error: "This payment is already fully refunded" };
  const want = p.amountCents == null ? left : Math.round(p.amountCents);
  if (!(want > 0)) return { ok: false, status: 400, error: "Enter an amount to refund" };
  if (want > left) return { ok: false, status: 400, error: `At most ${usd(left / 100)} can be refunded` };

  const creds = credsFromRow(await loadProcessorRow(supabase, p.orgId));
  if (!creds) return { ok: false, status: 400, error: "Dejavoo isn't set up (Ops → Settings → Payments)" };
  if ((a.environment || "sandbox") !== creds.env) {
    return { ok: false, status: 400, error: `This payment was made in ${a.environment}; the saved credentials are for ${creds.env}` };
  }

  // One refund at a time per payment: two taps must not refund twice.
  const now = p.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const { data: locked } = await supabase.from("payment_attempts")
    .update({ refund_lock_until: new Date(now + 90_000).toISOString() })
    .eq("reference_id", a.reference_id)
    .or(`refund_lock_until.is.null,refund_lock_until.lt.${nowIso}`)
    .select("reference_id");
  if (!locked || !(locked as unknown[]).length) return { ok: false, status: 409, error: "A refund for this payment is already in progress" };

  let n = Math.max(0, Number(a.refund_count) || 0);
  try {
    const full = want === left && (Number(a.refunded_cents) || 0) === 0;
    const run = async (type: 2 | 3, amountCents: number | null) => {
      n += 1;
      const ref = followUpReference(a.reference_id, type === 2 ? "V" : "R", n);
      const go = (token: string) => transact({ env: creds.env, token, tpn: creds.tpn, referenceId: ref, type, rrn: a.processor_rrn!, amountCents, fetchImpl: p.fetchImpl });
      try {
        return await go(await hppToken(supabase, creds, { fetchImpl: p.fetchImpl, now }));
      } catch (e) {
        // A cached token iPOSpays no longer accepts: mint a fresh one, once.
        if (e instanceof DejavooError && e.status === 401) return go(await hppToken(supabase, creds, { fetchImpl: p.fetchImpl, now, forceNew: true }));
        throw e;
      }
    };
    let method: "void" | "refund" = "refund";
    let res;
    if (full) {
      // Same day (batch still open): a void, so the charge never settles.
      res = await run(2, null);
      if (res.approved) method = "void";
      else res = await run(3, null);
    } else {
      res = await run(3, want);
    }
    if (!res.approved) {
      await supabase.from("payment_attempts").update({ refund_count: n, refund_lock_until: null }).eq("reference_id", a.reference_id);
      return { ok: false, status: 402, error: `Dejavoo declined the ${method}: ${res.message || "no reason given"}` };
    }
    const total = Math.min(chargeCents, (Number(a.refunded_cents) || 0) + want);
    await supabase.from("payment_attempts")
      .update({ refunded_cents: total, refund_count: n, refund_lock_until: null })
      .eq("reference_id", a.reference_id);
    const rec = await recordJobRefund(supabase, {
      paymentIntentId: "",
      chargeSessionId: ledgerKey(a.reference_id),
      chargeCents,
      refundedCents: total,
      fullyRefunded: total >= chargeCents,
      originalFeeCents: 0,
    });
    return {
      ok: true, method, refundedCents: want, totalRefundedCents: total, jobId: a.job_id,
      amountPaid: rec.ok ? rec.amountPaid : null, reverted: rec.ok ? rec.reverted : false,
    };
  } catch (e) {
    // The request may have reached Dejavoo before it failed, so the lock is
    // KEPT (it lapses on its own in 90 s) and the owner checks before retrying:
    // a blind retry could void / refund the same charge twice.
    await supabase.from("payment_attempts").update({ refund_count: n }).eq("reference_id", a.reference_id);
    console.error("[dejavoo] refund failed:", e instanceof Error ? e.message : e);
    return { ok: false, status: 502, error: "Couldn't confirm the refund with Dejavoo. Check the payment in the iPOSpays portal before trying again." };
  }
}
