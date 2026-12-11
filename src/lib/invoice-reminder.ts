/**
 * Unpaid invoice reminders: the rules for /api/invoices/reminders. PURE
 * (tested in invoice-reminder.test.ts).
 *
 * A job is reminded while it sits in "invoiced" with a balance due. Reminder
 * #1 goes 3 days after the invoice went out (jobs.invoice_sent_at, stamped by
 * a DB trigger when the status flips to invoiced), #2 at 7 days, #3 at 14,
 * then it stops. A payment that clears the balance, or any status change,
 * stops it too.
 */
import { readBlob } from "./job-blob";

export const INVOICE_REMINDER_DAYS = [3, 7, 14] as const;
export const MAX_INVOICE_REMINDERS = INVOICE_REMINDER_DAYS.length;
/** The cron runs once a day; a few hours of slack keeps an afternoon invoice
 *  from slipping a whole day. */
export const INVOICE_REMINDER_SLACK_HOURS = 6;

const DAY_MS = 86_400_000;
export const BANK_PENDING_HOLD_DAYS = 10;

/**
 * Bank transfers (ACH) still clearing, ONE ENTRY PER CHECKOUT SESSION:
 * blob.bankPaymentsPending = { [stripe session id]: { at, amount } }.
 * A job used to keep a single `bankPaymentPending` slot, so a second transfer
 * started before the first cleared overwrote it, and the first one clearing
 * then deleted the marker of the one still on its way: the customer was
 * shown (and reminded about) money already sent (job 03a794b5, Deborah,
 * 2026-12-11). That legacy slot is still read, as one more entry.
 */
export interface BankPendingEntry { key: string; at: string; amount: number }
const LEGACY_KEY = "";

export function bankPendingEntries(rooms: unknown): BankPendingEntry[] {
  const b = readBlob(rooms) as Record<string, unknown>;
  const out: BankPendingEntry[] = [];
  const add = (key: string, p: unknown) => {
    const e = p as { at?: unknown; amount?: unknown } | null | undefined;
    if (!e || typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at))) return;
    const amount = Number(e.amount);
    out.push({ key, at: e.at, amount: amount > 0 ? Math.round(amount * 100) / 100 : 0 });
  };
  const map = b.bankPaymentsPending;
  if (map && typeof map === "object" && !Array.isArray(map)) {
    for (const [k, v] of Object.entries(map as Record<string, unknown>)) if (k) add(k, v);
  }
  add(LEGACY_KEY, b.bankPaymentPending);
  return out;
}

const live = (e: BankPendingEntry, now: number) => now - Date.parse(e.at) < BANK_PENDING_HOLD_DAYS * DAY_MS;

/**
 * Change the blob's clearing list (pure; the blob is modified in place).
 * at = ISO time → this session's transfer started; at = null → it cleared or
 * failed, and only ITS entry goes. A session with no entry of its own (its
 * start was recorded before this list existed) clears the legacy slot, as
 * the old code did. Returns whether anything changed.
 */
export function applyBankPending(blob: Record<string, unknown>, sessionId: string, at: string | null, amount?: number): boolean {
  const raw = blob.bankPaymentsPending;
  const map: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  const key = sessionId || "unknown";
  if (at) {
    map[key] = { at, amount: Number(amount) || 0 };
    blob.bankPaymentsPending = map;
    return true;
  }
  if (key in map) {
    delete map[key];
    if (Object.keys(map).length) blob.bankPaymentsPending = map; else delete blob.bankPaymentsPending;
    return true;
  }
  if (blob.bankPaymentPending) { delete blob.bankPaymentPending; return true; }
  return false;
}

/** When the newest bank transfer still clearing was started, or null (none,
 *  or all older than the hold: a lost webhook). Invoice reminders wait while
 *  there is one. */
export function readBankPending(rooms: unknown, now: number = Date.now()): string | null {
  const open = bankPendingEntries(rooms).filter((e) => live(e, now));
  if (!open.length) return null;
  return open.reduce((a, e) => (Date.parse(e.at) > Date.parse(a.at) ? e : a)).at;
}

/** How much bank transfers (ACH) still clearing will pay, or 0: every
 *  transfer on its way, added up. It comes off what the customer is asked to
 *  pay (pay page, checkout, invoice, job screen) so they aren't billed for
 *  money already on its way (owner, 2026-12-07). A marker older than the hold
 *  is stale and counts as nothing. */
export function bankClearing(rooms: unknown, now: number = Date.now()): number {
  const sum = bankPendingEntries(rooms).filter((e) => live(e, now)).reduce((s, e) => s + e.amount, 0);
  return Math.round(sum * 100) / 100;
}
const HOUR_MS = 3_600_000;

export interface InvoiceReminderJob {
  /** When a bank transfer (ACH) for this job was started and hasn't cleared
   *  or failed yet (readBankPending). */
  bankPendingAt?: string | null;
  status?: string | null;
  archived?: boolean | null;
  total?: number | string | null;
  amount_paid?: number | string | null;
  invoice_sent_at?: string | null;
  invoice_reminder_count?: number | null;
}

/** What's still owed, rounded to cents (never negative). */
export function balanceDue(j: Pick<InvoiceReminderJob, "total" | "amount_paid">): number {
  const due = (Number(j.total) || 0) - (Number(j.amount_paid) || 0);
  return Math.max(0, Math.round(due * 100) / 100);
}

/** The reminder step (1-based) due now, or null. */
export function invoiceReminderDue(j: InvoiceReminderJob, now: number): number | null {
  if (j.status !== "invoiced" || j.archived === true) return null;
  if (balanceDue(j) <= 0) return null;
  // The customer already paid by bank transfer and it's clearing (about 4
  // business days): no "you still owe" reminder meanwhile (2.0 sweep). A
  // marker older than the hold is stale (a lost webhook) and is ignored.
  const pending = Date.parse(j.bankPendingAt || "");
  if (Number.isFinite(pending) && now - pending < BANK_PENDING_HOLD_DAYS * DAY_MS) return null;
  const sent = Date.parse(j.invoice_sent_at || "");
  if (!Number.isFinite(sent)) return null;
  const done = Math.max(0, Math.floor(Number(j.invoice_reminder_count) || 0));
  if (done >= MAX_INVOICE_REMINDERS) return null;
  const dueAt = sent + INVOICE_REMINDER_DAYS[done] * DAY_MS - INVOICE_REMINDER_SLACK_HOURS * HOUR_MS;
  return now >= dueAt ? done + 1 : null;
}

export type InvoiceChannel = "sms" | "email" | "owner";

/**
 * How a reminder goes out. Property managers get an email (they pay through
 * their own portals and a text per unit is noise); a text needs the
 * customer's recorded text opt-in (same rule as quote follow-ups); otherwise
 * email; with neither, the owner is alerted to reach out.
 */
export function invoiceChannel(p: {
  propertyManager: boolean;
  consent: boolean;
  phone?: string | null;
  email?: string | null;
}): InvoiceChannel {
  const hasEmail = (p.email || "").includes("@");
  const hasPhone = (p.phone || "").replace(/\D/g, "").length >= 10;
  if (p.propertyManager) return hasEmail ? "email" : "owner";
  if (p.consent && hasPhone) return "sms";
  return hasEmail ? "email" : "owner";
}
