/**
 * Job timeline — everything that happened on ONE job, in time order, from the
 * records the app already keeps: the request, the quote (sent / opened /
 * approved), visits, shifts worked, photos, receipts, the invoice, payment and
 * the review request. It replaces hunting through the job's sections to work
 * out "what happened, and when".
 *
 * PURE (tested in src/__tests__/job-timeline.test.ts): the caller passes the
 * job's own rows (lib/job-entries entriesForJob / receiptsForJob, the job's
 * schedule rows) and gets plain events back. Nothing is fetched or written.
 *
 * Rules:
 *  - An event is either a MOMENT (a real timestamp) or a DAY (a date with no
 *    clock time: a receipt's date, a visit with no set time).
 *  - Newest first. Visits still ahead are `upcoming` and sit at the top.
 *  - Photos carry no date of their own; the upload time is the number their
 *    file name starts with. Photos are grouped per day and kind ("4 before
 *    photos"), never listed one by one. A photo with no readable time is left
 *    out rather than guessed.
 *  - One line per shift: who, how long, from when to when. A shift still open
 *    says so.
 *  - Money is shown as recorded on the job (`amount_paid`, receipts): this is
 *    a record of events, not a second place to work out what is owed.
 *
 * Not in it yet (they are not on the phone already and would need a fetch):
 * the texts thread and each separate payment from the payments ledger.
 */
import { parseEntryDate, formatHours } from "./dates";
import { readBlob } from "./job-blob";
import { visitSnap } from "./schedule-notify";
import { readChangeOrders, coAmountText, coApprovalText } from "./change-orders";

export type TimelineKind =
  | "created" | "quote_sent" | "quote_viewed" | "quote_followup" | "approved"
  | "visit" | "shift" | "photos" | "receipt" | "invoice_sent" | "paid" | "review" | "change_order";

export interface TimelineEvent {
  kind: TimelineKind;
  /** Sort key, ms. A DAY event uses that day's local midnight. */
  at: number;
  /** false = a day with no clock time (show the date only). */
  timed: boolean;
  /** A visit that has not happened yet. */
  upcoming?: boolean;
  title: string;
  detail?: string;
}

export interface TimelineJob {
  id: string;
  created_at?: string | null;
  created_by?: string | null;
  rooms?: unknown;
  total?: number | null;
  amount_paid?: number | null;
  requested_tech?: string | null;
  quote_sent_at?: string | null;
  quote_viewed_at?: string | null;
  quote_view_count?: number | null;
  quote_followup_at?: string | null;
  quote_followup_count?: number | null;
  approved_at?: string | null;
  invoice_sent_at?: string | null;
  paid_at?: string | null;
  review_requested_at?: string | null;
}
export interface TimelineShift { user_name?: string | null; entry_date?: string | null; hours?: number | null; start_time?: string | null; end_time?: string | null }
export interface TimelineReceipt { amount?: number | null; receipt_date?: string | null; note?: string | null; vendor?: string | null }
export interface TimelineVisit { sched_date: string; end_date?: string | null; note?: string | null; job?: string | null; job_id?: string | null; start_time?: string | null }

const ms = (iso?: string | null): number | null => {
  if (!iso) return null;
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : null;
};
const dayMs = (raw?: string | null): number | null => parseEntryDate(raw)?.getTime() ?? null;
const money = (n: unknown) => `$${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const clock = (t: number) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** When a job photo was taken: the 13-digit number its file name starts with. */
export function photoTime(url: unknown): number | null {
  if (typeof url !== "string") return null;
  const name = url.split("?")[0].split("/").pop() || "";
  const m = name.match(/^(\d{13})(?=\D|$)/);
  if (!m) return null;
  const n = Number(m[1]);
  // Between 2020 and 2100: anything else is some other number, not a time.
  return n > 1_577_836_800_000 && n < 4_102_444_800_000 ? n : null;
}

const PHOTO_WORD: Record<string, string> = { before: "before", after: "after", work: "progress", receipt: "receipt" };

export function buildJobTimeline(input: {
  job: TimelineJob;
  shifts?: TimelineShift[];
  receipts?: TimelineReceipt[];
  visits?: TimelineVisit[];
  /** "Now", ms: decides which visits are still ahead. */
  now: number;
}): TimelineEvent[] {
  const { job, now } = input;
  const blob = readBlob(job.rooms) as Record<string, unknown>;
  const out: TimelineEvent[] = [];
  const add = (e: TimelineEvent | null) => { if (e && Number.isFinite(e.at)) out.push(e); };

  // ── The request ───────────────────────────────────────────────────────────
  const created = ms(job.created_at);
  if (created != null) {
    const via = typeof blob.leadSource === "string" && blob.leadSource ? blob.leadSource : "";
    add({
      kind: "created", at: created, timed: true,
      title: typeof blob.leadDescription === "string" && blob.leadDescription.trim() ? "Request came in" : "Job created",
      detail: [via && `from ${via}`, job.created_by && `by ${job.created_by}`].filter(Boolean).join(" · ") || undefined,
    });
  }

  // ── The quote ─────────────────────────────────────────────────────────────
  const sent = ms(job.quote_sent_at);
  if (sent != null) add({ kind: "quote_sent", at: sent, timed: true, title: "Quote sent", detail: Number(job.total) > 0 ? money(job.total) : undefined });
  const viewed = ms(job.quote_viewed_at);
  if (viewed != null) {
    const n = Number(job.quote_view_count) || 0;
    add({ kind: "quote_viewed", at: viewed, timed: true, title: "Customer opened the quote", detail: n > 1 ? `opened ${n} times, this was the last` : undefined });
  }
  const follow = ms(job.quote_followup_at);
  if (follow != null && (Number(job.quote_followup_count) || 0) > 0) {
    add({ kind: "quote_followup", at: follow, timed: true, title: "Quote follow-up sent", detail: `follow-up ${Number(job.quote_followup_count)}` });
  }
  const approval = (blob.approval && typeof blob.approval === "object" ? blob.approval : {}) as { at?: string; via?: string; signer?: string; by?: string; total?: number; tier?: string };
  const approved = ms(job.approved_at) ?? ms(approval.at);
  if (approved != null) {
    const how = approval.via === "online" ? "signed online" : approval.via ? `recorded (${approval.via})` : "";
    add({
      kind: "approved", at: approved, timed: true, title: "Quote approved",
      detail: [approval.signer && `by ${approval.signer}`, how, approval.tier && `option: ${approval.tier}`, Number(approval.total) > 0 && money(approval.total)].filter(Boolean).join(" · ") || undefined,
    });
  }

  // ── Change orders: sent, then approved / declined / cancelled ─────────────
  for (const c of readChangeOrders(blob)) {
    const what = `#${c.n} ${c.title}${c.amount ? ` (${coAmountText(c.amount)})` : ""}`;
    const sentAt = ms(c.sent_at);
    if (sentAt != null) add({ kind: "change_order", at: sentAt, timed: true, title: "Change order sent", detail: what });
    const decided = ms(c.decided_at);
    if (decided != null && c.status !== "draft" && c.status !== "sent") {
      const word = c.status === "approved" ? "approved" : c.status === "declined" ? "declined" : "cancelled";
      add({ kind: "change_order", at: decided, timed: true, title: `Change order ${word}`, detail: [what, coApprovalText(c).replace(/^Approved /, "")].filter(Boolean).join(" · ") });
    }
  }

  // ── Visits ────────────────────────────────────────────────────────────────
  for (const v of input.visits || []) {
    const snap = visitSnap(v, job.requested_tech);
    const day = dayMs(v.sched_date);
    if (day == null) continue;
    const time = snap.time || (typeof v.start_time === "string" ? v.start_time.slice(0, 5) : "");
    const [h, m] = time ? time.split(":").map(Number) : [NaN, NaN];
    const timed = Number.isFinite(h) && Number.isFinite(m);
    const at = timed ? day + (h * 60 + m) * 60_000 : day;
    // A day with no set time is "ahead" until that day is over.
    const upcoming = (timed ? at : day + 86_400_000) > now;
    add({
      kind: "visit", at, timed, upcoming,
      title: upcoming ? "Visit scheduled" : "Visit",
      // The clock time is shown beside the row, so it is not repeated here.
      detail: [timed ? "" : "no set time", snap.crew.length ? snap.crew.join(", ") : "", snap.end ? `through ${snap.end}` : ""].filter(Boolean).join(" · ") || undefined,
    });
  }

  // ── Shifts worked ─────────────────────────────────────────────────────────
  for (const s of input.shifts || []) {
    const start = ms(s.start_time), end = ms(s.end_time);
    const who = (s.user_name || "").trim() || "Someone";
    if (start != null) {
      add({
        kind: "shift", at: start, timed: true,
        title: end != null ? `${who} worked ${formatHours(s.hours)}` : `${who} clocked in`,
        detail: end != null ? `${clock(start)} to ${clock(end)}` : "still on the clock",
      });
    } else {
      // Hours typed in by hand: a day and an amount, no clock times.
      const day = dayMs(s.entry_date);
      if (day != null && (Number(s.hours) || 0) > 0) add({ kind: "shift", at: day, timed: false, title: `${who} worked ${formatHours(s.hours)}`, detail: "hours entered by hand" });
    }
  }

  // ── Photos: per day and kind ──────────────────────────────────────────────
  const groups = new Map<string, { at: number; n: number; word: string }>();
  for (const p of Array.isArray(blob.photos) ? (blob.photos as { url?: unknown; type?: unknown }[]) : []) {
    const t = photoTime(p?.url);
    if (t == null) continue;
    const d = new Date(t);
    const word = PHOTO_WORD[String(p.type || "")] || "";
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}|${word}`;
    const g = groups.get(key);
    if (g) { g.n++; g.at = Math.min(g.at, t); } else groups.set(key, { at: t, n: 1, word });
  }
  for (const g of groups.values()) {
    add({ kind: "photos", at: g.at, timed: true, title: `${g.n} ${g.word ? `${g.word} ` : ""}${g.n === 1 ? "photo" : "photos"} added` });
  }

  // ── Receipts ──────────────────────────────────────────────────────────────
  for (const r of input.receipts || []) {
    const day = dayMs(r.receipt_date);
    if (day == null) continue;
    const amt = Number(r.amount) || 0;
    const store = (r.vendor || "").trim() || (r.note || "").trim().slice(0, 60);
    add({ kind: "receipt", at: day, timed: false, title: amt < 0 ? `Refund ${money(-amt)}` : `Receipt ${money(amt)}`, detail: store || undefined });
  }

  // ── Invoice, payment, review ──────────────────────────────────────────────
  const inv = ms(job.invoice_sent_at);
  if (inv != null) add({ kind: "invoice_sent", at: inv, timed: true, title: "Invoice sent", detail: Number(job.total) > 0 ? money(job.total) : undefined });
  const paid = ms(job.paid_at);
  if (paid != null) add({ kind: "paid", at: paid, timed: true, title: "Paid", detail: Number(job.amount_paid) > 0 ? money(job.amount_paid) : Number(job.total) > 0 ? money(job.total) : undefined });
  const rev = ms(job.review_requested_at);
  if (rev != null) add({ kind: "review", at: rev, timed: true, title: "Review requested" });

  // Upcoming visits first (soonest at the top), then everything else newest first.
  return out.sort((a, b) => {
    if (!!a.upcoming !== !!b.upcoming) return a.upcoming ? -1 : 1;
    if (a.upcoming) return a.at - b.at;
    return b.at - a.at;
  });
}

/** Events grouped under their day, in the order given. */
export function timelineDays(events: TimelineEvent[]): { key: string; label: string; events: TimelineEvent[] }[] {
  const out: { key: string; label: string; events: TimelineEvent[] }[] = [];
  for (const e of events) {
    const d = new Date(e.at);
    const key = `${e.upcoming ? "up" : "d"}-${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    const last = out[out.length - 1];
    if (last && last.key === key) { last.events.push(e); continue; }
    out.push({
      key,
      label: d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
      events: [e],
    });
  }
  return out;
}

/** The clock time to show beside an event ("" for a day-only one). */
export const timelineClock = (e: TimelineEvent): string => (e.timed ? clock(e.at) : "");
