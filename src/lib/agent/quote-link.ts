/**
 * get_quote_link — the customer's approve-and-sign link for one saved quote,
 * the same link Creed's own Send puts in its email / text
 * (`/status?job=<id>&t=<signJobToken(id)>`, lib/job-token.ts). It lets an
 * assistant or another app send the quote its own way.
 *
 * Pure helpers here (tested in quote-link.test.ts); the handler lives in
 * tools-read.ts. The business always comes from the caller's key, so a quote
 * number can only ever match that business's own jobs.
 */
import { signJobToken } from "../job-token";
import { siteOrigin } from "../site-url";
import { isUuid } from "./plan";

/** A job id, or a quote number ("QT-A034EE", "qt a034ee", "a034ee"): the
 *  first 6 hex of the job id, as Creed prints it on the quote. */
export type QuoteRef = { kind: "id"; id: string } | { kind: "prefix"; prefix: string; lo: string; hi: string };

export function parseQuoteRef(raw: unknown): QuoteRef | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (isUuid(s)) return { kind: "id", id: s.toLowerCase() };
  const m = /^(?:qt[\s#:-]*)?([0-9a-f]{6})$/i.exec(s);
  if (!m) return null;
  const p = m[1].toLowerCase();
  // uuids sort as text, so every id starting with p sits in [lo, hi].
  return { kind: "prefix", prefix: p, lo: `${p}00-0000-0000-0000-000000000000`, hi: `${p}ff-ffff-ffff-ffff-ffffffffffff` };
}

/** "QT-" + the first 6 of the job id, upper case (what the quote PDF shows). */
export const quoteNumber = (jobId: string) => `QT-${jobId.slice(0, 6).toUpperCase()}`;

/** The signed approve-and-sign link a customer gets. Never logged or stored. */
export function approvalLink(jobId: string): string {
  return `${siteOrigin()}/status?job=${encodeURIComponent(jobId)}&t=${encodeURIComponent(signJobToken(jobId))}`;
}
