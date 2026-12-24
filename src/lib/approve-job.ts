/**
 * The one place a quote approval is applied to a job — shared by the
 * customer's online approval (/api/jobs/approve) and an approval the owner
 * records for a customer who doesn't do it online (/api/jobs/record-approval),
 * so both lock the job exactly the same way:
 *   - status quoted → accepted;
 *   - three-tier: the picked option sets the job total + labor/material/
 *     hour totals (from the blob's stored tierTotals/tierBreakdown, computed by
 *     the editor's pricing cascade) and the crew work order is cut down to that
 *     option's tasks; `acceptedTier` is stamped;
 *   - a quote sent as ONE tier (`sentTier`) is approved online as that tier;
 *   - an approval record (scope fingerprint + approved amount, + how it was
 *     approved) goes on the rooms blob so the PDF knows what was signed.
 */
import { itemInTier, type TierKey } from "./tiers";
import { scopeFingerprint, type ApprovalRecord, type ApprovalVia } from "./approval";
import { tryReadBlob } from "./job-blob";
import { readSentTier } from "./quote-blob";
import { coSum } from "./change-orders";

type JobRow = { status?: string | null; rooms?: unknown; total?: number | string | null };

export function applyApproval(
  job: JobRow,
  opts: {
    signature: string; tier?: TierKey | null; nowIso: string; via?: ApprovalVia; by?: string; signer?: string; ip?: string | null;
    /** The business's time zone (organizations.booking_tz via orgToday). The
     *  server runs on UTC, so without it an evening signature in Wichita was
     *  dated the NEXT day (burn sweep 2026-12-12). */
    tz?: string | null;
  },
): { patch: Record<string, unknown>; blob: Record<string, unknown> | null; approval: ApprovalRecord | null } {
  const patch: Record<string, unknown> = {
    client_signature: opts.signature,
    signature_date: signatureDate(opts.nowIso, opts.tz),
    approved_at: opts.nowIso,
    approved_ip: opts.ip || null,
  };
  if (job.status === "quoted") patch.status = "accepted";

  // Malformed / missing blob → null: approve on the stored total, no record.
  const blob: Record<string, unknown> | null = tryReadBlob(job.rooms);

  // A quote SENT as one tier (send menu) is approved online as that tier,
  // whatever the request says — the customer was only offered that one.
  // An owner-recorded approval may still pick any tier.
  const sent = opts.via === "online" ? readSentTier(blob) : null;
  const tier = sent ?? opts.tier;
  if (blob && (tier === "base" || tier === "better" || tier === "best")) {
    const tt = blob.tierTotals as Record<string, number> | undefined;
    if (blob.tieredQuote === true && tt && typeof tt[tier] === "number" && tt[tier] >= 0) {
      // Plus change orders already approved on the job (a job worked before
      // its quote was ever signed can have them): change-orders.ts row rule.
      const co = coSum(blob);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      patch.total = r2(tt[tier] + co.amount);
      blob.acceptedTier = tier;
      const bk = (blob.tierBreakdown as Record<string, { labor?: number; mat?: number; hrs?: number }> | undefined)?.[tier];
      if (bk) {
        if (typeof bk.labor === "number") patch.total_labor = r2(bk.labor + co.labor);
        if (typeof bk.mat === "number") patch.total_mat = r2(bk.mat + co.mat);
        if (typeof bk.hrs === "number") patch.total_hrs = r2(bk.hrs + co.hrs);
      }
      // Tasks carry their line's option membership; untagged/legacy tasks
      // fall back to itemInTier's cumulative reading (never silently hidden).
      if (Array.isArray(blob.workOrder)) {
        blob.workOrder = (blob.workOrder as { tier?: string; tiers?: TierKey[] }[]).filter((w) => itemInTier(w, tier));
      }
    }
  }

  let approval: ApprovalRecord | null = null;
  if (blob) {
    const at = blob.acceptedTier;
    approval = {
      v: 1,
      fp: scopeFingerprint(Array.isArray(blob.rooms) ? (blob.rooms as never) : []),
      total: typeof patch.total === "number" ? patch.total : Number(job.total) || 0,
      at: opts.nowIso,
      ...(at === "base" || at === "better" || at === "best" ? { tier: at as TierKey } : {}),
      ...(opts.via && opts.via !== "online" ? { via: opts.via } : {}),
      ...(opts.by ? { by: opts.by.slice(0, 80) } : {}),
      ...(opts.signer ? { signer: opts.signer.slice(0, 100) } : {}),
    };
    blob.approval = approval;
  }
  return { patch, blob, approval };
}

/** The calendar day a signature was made, as M/D/YYYY, in the business's
 *  time zone. An unknown / invalid zone keeps the old reading (the clock of
 *  whatever machine runs this). */
export function signatureDate(nowIso: string, tz?: string | null): string {
  const d = new Date(nowIso);
  if (tz) {
    try { return new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(d); } catch { /* bad zone */ }
  }
  return d.toLocaleDateString();
}

/**
 * Why a customer can't approve this job online right now (null = they can).
 * One list for the approve route (2.0 sweep: an ARCHIVED quote, old or
 * replaced by a revised one, could still be signed from its texted link).
 */
export function approvalBlocker(job: { status?: string | null; client_signature?: string | null; archived?: boolean | null }): { error: string; status: number; already?: true } | null {
  if (job.client_signature) return { error: "This quote has already been approved.", status: 409, already: true };
  if (job.status === "lead") return { error: "Your quote isn't ready yet — you'll get a link once it's sent.", status: 409 };
  if (job.archived) return { error: "This quote is no longer active. Please contact us for an updated quote.", status: 409 };
  return null;
}
