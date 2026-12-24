import { type SupabaseClient } from "@supabase/supabase-js";
import { dispatchNotifications, resolveRecipients } from "@/lib/notify-server";
import { readBlob } from "@/lib/job-blob";
import { applyBankPending } from "@/lib/invoice-reminder";
import { whereBlobIs } from "@/lib/blob-guard";
import { usd } from "@/lib/money";

/**
 * Owner/manager alerts for bank transfer (ACH) payments, which settle days
 * after the customer finishes checkout:
 *  - "started": the customer authorized a bank payment; nothing is recorded on
 *    the job yet (it lands when Stripe says the money cleared).
 *  - "failed":  the bank payment didn't go through; the job still owes it.
 * The "cleared" case is the ordinary payment-received alert from
 * fulfillJobPayment.
 *
 * Uses the existing payment_received notification type (already allowed by the
 * notifications CHECK constraint). Best-effort and never throws: an alert must
 * not affect payment handling or make Stripe retry the webhook.
 */
export async function notifyBankPayment(
  supabase: SupabaseClient,
  p: { jobId: string; orgId: string; amount: number; stage: "started" | "failed" },
): Promise<void> {
  try {
    if (!p.jobId || !p.orgId) return;
    const { data: jobRows } = await supabase
      .from("jobs").select("property, client").eq("id", p.jobId).eq("org_id", p.orgId).limit(1);
    const job = jobRows?.[0] as { property?: string | null; client?: string | null } | undefined;
    if (!job) return;
    const property = job.property || "a job";
    const who = job.client ? ` from ${job.client}` : "";
    const amt = usd(Number(p.amount) || 0);

    const title = p.stage === "started" ? "Bank payment on its way" : "Bank payment failed";
    const body = p.stage === "started"
      ? `${amt} for ${property}${who} by bank transfer. It usually clears in about 4 business days; the job updates when it does.`
      : `The ${amt} bank transfer for ${property}${who} didn't go through. The balance is still owed.`;

    // Stripe can resend a webhook event: skip a byte-identical alert for this
    // job from the last 10 minutes. Best-effort.
    try {
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { data: dupe } = await supabase
        .from("notifications").select("id")
        .eq("org_id", p.orgId).eq("job_id", p.jobId).eq("body", body)
        .gte("created_at", since).limit(1);
      if (dupe && dupe.length) return;
    } catch { /* proceed */ }

    const recipients = await resolveRecipients(supabase, p.orgId, { managers: true, event: "none" });
    if (!recipients.length) return;
    await dispatchNotifications(supabase, {
      orgId: p.orgId,
      type: "payment_received",
      title,
      body,
      jobId: p.jobId,
      recipients,
    });
  } catch (e) {
    console.error("[bank-payment] notification failed:", e);
  }
}

/**
 * Mark (at = ISO time) or clear (null) "this checkout session's bank transfer
 * is clearing" on the job blob (lib/invoice-reminder.ts applyBankPending: one
 * entry per session, so a second transfer is never erased by the first one
 * clearing), so invoice reminders don't ask a customer who already paid.
 * The write only lands over the blob it read (an office save or a second
 * webhook in between is re-read and re-applied). Best-effort, never throws.
 */
export async function setBankPending(
  supabase: SupabaseClient,
  p: { jobId: string; orgId: string; sessionId: string; at: string | null; amount?: number },
): Promise<void> {
  try {
    if (!p.jobId || !p.orgId) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data } = await supabase.from("jobs").select("rooms").eq("id", p.jobId).eq("org_id", p.orgId).maybeSingle();
      if (!data) return;
      const rooms = (data as { rooms?: unknown }).rooms;
      const blob = readBlob(rooms) as Record<string, unknown>;
      if (!applyBankPending(blob, p.sessionId, p.at, p.amount)) return;
      // Over-long blobs go without the "unchanged" filter (lib/blob-guard.ts):
      // sent whole, Supabase refused the write and big jobs never got their
      // marker set or cleared (2026-12-20).
      const q = supabase.from("jobs").update({ rooms: JSON.stringify(blob) }).eq("id", p.jobId).eq("org_id", p.orgId);
      const { data: hit, error } = await whereBlobIs(q, rooms).select("id");
      if (hit?.length) return;
      if (error) console.error("[bank-payment] marker write failed, retrying:", error.message);
    }
    console.error("[bank-payment] marker not saved: the job kept changing");
  } catch (e) {
    console.error("[bank-payment] marker not saved:", e);
  }
}
