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

/** The job blob's bank-transfer-clearing marker (set by the Stripe webhook),
 *  or null. */
export function readBankPending(rooms: unknown): string | null {
  const b = readBlob(rooms) as Record<string, unknown>;
  const v = (b.bankPaymentPending as { at?: unknown } | undefined)?.at;
  return typeof v === "string" && v ? v : null;
}

/** How much a bank transfer (ACH) that is still clearing will pay, or 0. It
 *  comes off what the customer is asked to pay (pay page, checkout, invoice,
 *  job screen) so they aren't billed for money already on its way (owner,
 *  2026-12-07: a customer's $503.20 deposit was invoiced again in full while
 *  it cleared). A marker older than the hold is stale and counts as nothing. */
export function bankClearing(rooms: unknown, now: number = Date.now()): number {
  const b = readBlob(rooms) as Record<string, unknown>;
  const p = b.bankPaymentPending as { at?: unknown; amount?: unknown } | undefined;
  const at = Date.parse(typeof p?.at === "string" ? p.at : "");
  if (!Number.isFinite(at) || now - at >= BANK_PENDING_HOLD_DAYS * DAY_MS) return 0;
  const amount = Number(p?.amount);
  return amount > 0 ? Math.round(amount * 100) / 100 : 0;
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
