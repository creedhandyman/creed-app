/**
 * Sending a quote, an invoice or a job update to the customer BY HAND: the
 * rules shared by the Jobs send strip, Work mode's "Complete & invoice" step,
 * the On the way buttons, the customer page and the share card. PURE (tested
 * in job-send.test.ts).
 *
 * The rule (owner, 2026-11-10): Twilio sends only Creed's AUTOMATIC texts
 * (review requests, reminders, auto replies and other system texts). Anything
 * a business sends a customer by hand goes through the phone's own Messages
 * app, from the sender's own number, with the number and the text filled in.
 */
import { bankClearing } from "./invoice-reminder";
import { usd } from "@/lib/money";

/** An `sms:` link that opens the phone's Messages app with the number and the
 *  text filled in. "?&body=" is the form that prefills the body on BOTH iOS
 *  and Android; the number is stripped to digits/+ so punctuation can't break
 *  it. No number = Messages opens with the text and the sender picks a contact. */
export function smsHref(phone: string | null | undefined, body: string): string {
  const to = (phone || "").replace(/[^\d+]/g, "");
  return `sms:${to}?&body=${encodeURIComponent(body)}`;
}

type Billable = { total?: number | null; amount_paid?: number | null; rooms?: unknown };
const cents = (n: number) => Math.round(n * 100) / 100;

/** Paid-to-date, a bank transfer still clearing (lib/invoice-reminder.ts
 *  bankClearing), and what the customer still owes once it lands, to the cent. */
export function balanceOf(job: Billable, now: number = Date.now()): { paid: number; clearing: number; due: number } {
  const paid = cents(Number(job.amount_paid) || 0);
  const owed = cents(Math.max(0, (Number(job.total) || 0) - paid));
  const clearing = cents(Math.min(owed, bankClearing(job.rooms, now)));
  return { paid, clearing, due: cents(owed - clearing) };
}

/** Paid in full: a real total, money received, nothing left owing. On a job
 *  whose work isn't done yet this is a prepayment (the job keeps its status
 *  until it is completed, then goes straight to Paid). Money still clearing
 *  doesn't count: it isn't received yet. */
export function isPaidUp(job: Billable): boolean {
  const { paid, clearing, due } = balanceOf(job);
  return (Number(job.total) || 0) > 0 && paid > 0 && due + clearing <= 0.009;
}

/** The invoice text: the balance and the job link (the customer pays there). */
export function invoiceText(
  job: Billable & { client?: string | null; property?: string | null },
  o: { url: string; orgName?: string | null; payOnline?: boolean; now?: number },
): string {
  const { paid, clearing, due } = balanceOf(job, o.now);
  const name = job.client || "there";
  const prop = job.property || "your property";
  const lines = [`Hi ${name}! Here's your invoice from ${o.orgName || "us"} for ${prop}.`, ""];
  const after = [
    ...(paid > 0 ? [`the ${usd(paid)} you already paid`] : []),
    ...(clearing > 0 ? [`your ${usd(clearing)} bank payment, which is still clearing`] : []),
  ];
  lines.push(after.length ? `Balance due: ${usd(due)} (after ${after.join(" and ")})` : `Total due: ${usd(due)}`);
  if (o.url) lines.push("", o.payOnline ? `View & pay online: ${o.url}` : `View your invoice: ${o.url}`);
  return lines.join("\n");
}
