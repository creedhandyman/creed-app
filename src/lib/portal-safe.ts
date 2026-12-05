/**
 * What the customer portal (/api/portal/me) may send about a job and its
 * receipts (2.0 sweep, 2026-12-05). It sent each receipt's amount + note
 * (the contractor's material cost per job, so the customer could work out
 * the margin) and the raw job row (platform fee, Stripe intent, who created
 * it, referral attribution). The portal only shows a receipt COUNT.
 */
export function portalReceipt(r: { id?: unknown; job_id?: unknown; receipt_date?: unknown }) {
  return { id: r.id, job_id: r.job_id, receipt_date: r.receipt_date ?? null };
}

/** The same internal fields /api/public/job strips. */
const INTERNAL_JOB_FIELDS = ["stripe_payment_intent_id", "platform_fee_cents", "created_by", "referrer_tech_id", "approved_ip"] as const;

export function portalJobFields<T extends Record<string, unknown>>(j: T): Omit<T, (typeof INTERNAL_JOB_FIELDS)[number]> {
  const out: Record<string, unknown> = { ...j };
  for (const k of INTERNAL_JOB_FIELDS) delete out[k];
  return out as Omit<T, (typeof INTERNAL_JOB_FIELDS)[number]>;
}
