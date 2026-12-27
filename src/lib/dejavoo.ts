/**
 * iPOSpays (Dejavoo) API client: the ONLY code that calls iPOSpays.
 *
 *   - mintToken     POST auth.../v1/authenticate-token        (API key + secret → JWT, header `token`)
 *   - createPayLink POST payment.../api/v3/external-payment-transaction   (Hosted Payment Page link)
 *   - queryStatus   GET  api.../v1/queryPaymentStatus          (header Authorization = the TPN's Ecom token)
 *   - cancelLink    POST payment.../api/v1/cancel              (header Authorization = the link's `t`)
 *   - transact      POST payment.../api/v3/iposTransact         (2 = void, 3 = refund, by the original RRN)
 *
 * Sandbox hosts end in .tech, live in .com. Every call takes `fetchImpl` so the
 * tests can stand in for iPOSpays. Nothing here reads the database or env:
 * credentials come in decrypted from lib/processor-creds.ts, server side only.
 * API facts: docs/claude/dejavoo-payments.md (from the iPOSpays Developer
 * Central bundles, 2026-11-16).
 */
import { randomBytes } from "crypto";

export type DejavooEnv = "sandbox" | "live";
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function dejavooUrls(env: DejavooEnv) {
  const tld = env === "live" ? "com" : "tech";
  return {
    auth: `https://auth.ipospays.${tld}/v1/authenticate-token`,
    hpp: `https://payment.ipospays.${tld}/api/v3/external-payment-transaction`,
    query: `https://api.ipospays.${tld}/v1/queryPaymentStatus`,
    cancel: `https://payment.ipospays.${tld}/api/v1/cancel`,
    transact: `https://payment.ipospays.${tld}/api/v3/iposTransact`,
  };
}

export class DejavooError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
    this.name = "DejavooError";
  }
}

/** A transactionReferenceId: alphanumeric only, at most 42 characters. Ours
 *  are "CR" + 24 hex characters, unique by randomness (Creed also keeps them
 *  UNIQUE in payment_attempts). */
export function newReferenceId(): string {
  return `CR${randomBytes(12).toString("hex")}`;
}

/** Follow-up references (void / refund) built from the original one: still
 *  alphanumeric and well under 42 characters. */
export function followUpReference(ref: string, kind: "V" | "R", n: number): string {
  return `${ref}${kind}${Math.max(0, Math.floor(n))}`.slice(0, 42);
}

export const isTpn = (s: string) => /^\d{12}$/.test(s);

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const v = await res.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** "AUTH_ERR_001: API Key is required." / the first validation error. Never
 *  includes anything we sent. */
function errorText(body: Record<string, unknown>, fallback: string): string {
  const errs = body.errors;
  if (Array.isArray(errs) && errs.length) {
    const e = errs[0] as { field?: string; message?: string };
    return [e.field, e.message].filter(Boolean).join(": ") || fallback;
  }
  // The query API answers { error, status } rather than a message field.
  const msg = body.errorMessage || body.responseMessage || body.message || body.error;
  const code = body.errorCode;
  return [code, msg].filter(Boolean).join(": ") || fallback;
}

// ── Auth token ──────────────────────────────────────────────────────────────

/** Ask for a 24 h token; Creed re-mints it well before then. */
export const TOKEN_MINUTES = 1440;

export async function mintToken(a: {
  env: DejavooEnv; apiKey: string; secretKey: string; fetchImpl?: FetchLike; now?: number;
}): Promise<{ token: string; expiresAt: number }> {
  const f = a.fetchImpl || fetch;
  const res = await f(dejavooUrls(a.env).auth, {
    method: "POST",
    headers: { apiKey: a.apiKey, secretKey: a.secretKey, jwtTokenExpiryMinutes: String(TOKEN_MINUTES) },
  });
  const body = await readJson(res);
  const token = typeof body.token === "string" ? body.token : "";
  if (!res.ok || !token) throw new DejavooError(errorText(body, `auth failed (${res.status})`), res.status, String(body.errorCode || ""));
  return { token, expiresAt: (a.now ?? Date.now()) + TOKEN_MINUTES * 60_000 };
}

// ── Hosted Payment Page link ────────────────────────────────────────────────

/** iPOSpays preferences.integrationType. */
export const INTEGRATION = { ecommerce: 1, sendLink: 3, qr: 4 } as const;

export interface PayLinkInput {
  env: DejavooEnv;
  token: string;
  tpn: string;
  referenceId: string;
  amountCents: number;
  /** A tip the customer already picked in Creed, in cents (0 = none). */
  tipCents?: number;
  expiryDays?: number;
  integrationType?: number;
  /** Server-to-server callback + the secret it must carry back. */
  postApi: string;
  authHeader: string;
  /** Where the customer's browser lands. */
  returnUrl: string;
  failureUrl?: string;
  cancelUrl?: string;
  merchantName?: string;
  logoUrl?: string | null;
  themeColor?: string | null;
  description?: string;
  fetchImpl?: FetchLike;
}

const clip = (s: string | null | undefined, n: number) => (s || "").slice(0, n);
const isHex = (s: string | null | undefined) => !!s && /^#[0-9a-f]{6}$/i.test(s);

/** The HPP request body. Pure, so the tests can check what Creed sends. */
export function payLinkBody(p: PayLinkInput) {
  const tip = Math.max(0, Math.round(Number(p.tipCents) || 0));
  return {
    merchantAuthentication: { merchantId: p.tpn, transactionReferenceId: p.referenceId },
    transactionRequest: {
      transactionType: 1,
      amount: String(Math.round(p.amountCents)),
      // Both default to TRUE: iPOSpays would add its own fee / tax on top of a
      // Creed invoice total that already includes tax.
      calculateFee: false,
      calculateTax: false,
      // The tip is picked on Creed's own page (lib/tips.ts), not iPOSpays'.
      tipsInputPrompt: false,
      ...(tip > 0 ? { tipAmount: String(tip) } : {}),
      expiry: Math.min(31, Math.max(1, Math.round(p.expiryDays || 1))),
    },
    notificationOption: {
      notifyByPOST: true,
      postAPI: p.postApi,
      authHeader: clip(p.authHeader, 50),
      notifyByRedirect: true,
      returnUrl: p.returnUrl,
      failureUrl: p.failureUrl || p.returnUrl,
      cancelUrl: p.cancelUrl || "",
      notifyBySMS: false,
    },
    preferences: {
      integrationType: p.integrationType || INTEGRATION.ecommerce,
      avsVerification: false,
      // Creed sends the link and the receipt itself.
      eReceipt: false,
      eReceiptInputPrompt: false,
      sendPaymentLink: false,
      requestCardToken: false,
      shortenURL: false,
      integrationVersion: "v2",
    },
    personalization: {
      merchantName: clip(p.merchantName, 35),
      // HPP takes only small PNG logos; a business logo that isn't one would
      // fail the whole request, so only a .png URL is passed.
      logoUrl: p.logoUrl && /\.png(\?|$)/i.test(p.logoUrl) ? p.logoUrl : "",
      themeColor: isHex(p.themeColor) ? p.themeColor! : "",
      description: clip(p.description, 150),
      payNowButtonText: "",
      buttonColor: isHex(p.themeColor) ? p.themeColor! : "",
      cancelButtonText: "",
      disclaimer: "",
    },
  };
}

/** The `t` value of an HPP URL (Cancel Payment Link needs it). */
export function hppTokenOf(url: string): string | null {
  try { return new URL(url).searchParams.get("t"); } catch { return null; }
}

export async function createPayLink(p: PayLinkInput): Promise<{ url: string; hppToken: string | null }> {
  const f = p.fetchImpl || fetch;
  const res = await f(dejavooUrls(p.env).hpp, {
    method: "POST",
    headers: { "Content-Type": "application/json", token: p.token },
    body: JSON.stringify(payLinkBody(p)),
  });
  const body = await readJson(res);
  const url = typeof body.information === "string" ? body.information : "";
  if (!res.ok || !/^https:\/\//i.test(url)) {
    throw new DejavooError(errorText(body, `pay link failed (${res.status})`), res.status);
  }
  return { url, hppToken: hppTokenOf(url) };
}

// ── Query Payment Status ────────────────────────────────────────────────────

export interface DejavooStatus {
  /** 200 paid · 400 declined/failed · 401 cancelled · 402 rejected · null = nothing yet. */
  responseCode: number | null;
  responseMessage: string;
  errResponseMessage: string;
  transactionReferenceId: string;
  transactionId: string;
  rrn: string;
  /** All in cents. */
  amountCents: number;
  tipsCents: number;
  feeCents: number;
  taxCents: number;
  totalCents: number;
  cardType: string;
  last4: string;
}

/** Dollars ("125.25" / 125.25) → cents; junk → 0. */
export function dollarsToCents(v: unknown): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** Read a queryPaymentStatus body. What the API really sends (seen 2026-12-26)
 *  is { status, data } with amounts in CENTS; the iposHPResponse shape in the
 *  docs is read as dollars. */
export function readStatus(body: Record<string, unknown>): DejavooStatus {
  const data = body.data as Record<string, unknown> | null | undefined;
  const wrapped = !!data && typeof data === "object" && "responseCode" in data;
  const r = ((wrapped ? data : body.iposHPResponse || body.iposhpresponse || body) as Record<string, unknown>) || {};
  const toCents = wrapped ? (v: unknown) => Math.round(Number(str(v).replace(/,/g, "")) || 0) : dollarsToCents;
  const code = parseInt(str(r.responseCode), 10);
  return {
    responseCode: Number.isFinite(code) ? code : null,
    responseMessage: str(r.responseMessage),
    errResponseMessage: str(r.errResponseMessage),
    transactionReferenceId: str(r.transactionReferenceId),
    transactionId: str(r.transactionId),
    rrn: str(r.rrn),
    amountCents: toCents(r.amount),
    tipsCents: toCents(r.tips),
    feeCents: toCents(r.customFee),
    taxCents: toCents(r.localTax) + toCents(r.stateTax),
    totalCents: toCents(r.totalAmount),
    cardType: str(r.cardType),
    last4: str(r.cardLast4Digit).replace(/\D/g, "").slice(-4),
  };
}

export async function queryStatus(a: {
  env: DejavooEnv; ecomToken: string; tpn: string; referenceId: string; fetchImpl?: FetchLike;
}): Promise<DejavooStatus> {
  const f = a.fetchImpl || fetch;
  const u = new URL(dejavooUrls(a.env).query);
  u.searchParams.set("tpn", a.tpn);
  u.searchParams.set("transactionReferenceId", a.referenceId);
  const res = await f(u.toString(), { method: "GET", headers: { Authorization: a.ecomToken } });
  const body = await readJson(res);
  if (res.status === 401 || res.status === 403) throw new DejavooError("the Ecom token was refused", res.status);
  if (!res.ok && !body.iposHPResponse && !body.data) {
    // An answer in a shape we don't know still says why, so keep a piece of it.
    const raw = Object.keys(body).length ? `: ${JSON.stringify(body).slice(0, 100)}` : "";
    const why = errorText(body, "");
    throw new DejavooError(`status query failed (${res.status})${why ? `: ${why}` : raw}`, res.status);
  }
  const status = readStatus(body);
  // Anything but "paid" goes in the log as sent (amounts + last 4, no keys).
  if (status.responseCode !== 200) console.log(`[dejavoo] status answer ${res.status}: ${JSON.stringify(body).slice(0, 700)}`);
  return status;
}

export type PaidCheck =
  | { ok: true; transactionId: string; rrn: string; jobCents: number; tipCents: number; brand: string; last4: string }
  | { ok: false; reason: "pending" | "declined" | "cancelled" | "mismatch"; message: string };

/**
 * Is this the payment Creed asked for? Only a 200 for OUR reference whose
 * job share (total less tip, fee and tax; falls back to amount less tip) is
 * the attempt's amount counts. The callback and the redirect are never trusted
 * on their own: this runs on Dejavoo's own answer to queryPaymentStatus.
 */
export function checkPaid(s: DejavooStatus, expect: { referenceId: string; amountCents: number }): PaidCheck {
  if (s.responseCode === 401 || s.responseCode === 402) return { ok: false, reason: "cancelled", message: s.responseMessage || "cancelled by customer" };
  if (s.responseCode === 400) return { ok: false, reason: "declined", message: s.errResponseMessage || s.responseMessage || "declined" };
  if (s.responseCode !== 200) return { ok: false, reason: "pending", message: s.responseMessage || "not paid yet" };
  if (s.transactionReferenceId && s.transactionReferenceId !== expect.referenceId) {
    return { ok: false, reason: "mismatch", message: "reference id does not match" };
  }
  if (!s.transactionId && !s.rrn) return { ok: false, reason: "mismatch", message: "no transaction id" };
  const jobCents = s.totalCents > 0
    ? s.totalCents - s.tipsCents - s.feeCents - s.taxCents
    : s.amountCents;
  // v2 may report `amount` as the base or as base + tip; the total works either way.
  if (Math.abs(jobCents - expect.amountCents) > 1 && Math.abs(s.amountCents - expect.amountCents) > 1) {
    return { ok: false, reason: "mismatch", message: `charged ${jobCents}¢, expected ${expect.amountCents}¢` };
  }
  return { ok: true, transactionId: s.transactionId || s.rrn, rrn: s.rrn, jobCents: expect.amountCents, tipCents: Math.max(0, s.tipsCents), brand: s.cardType, last4: s.last4 };
}

// ── Cancel / void / refund ─────────────────────────────────────────────────

/** true = cancelled; false = iPOSpays refused (already paid, cancelled or expired). */
export async function cancelLink(a: { env: DejavooEnv; hppToken: string; fetchImpl?: FetchLike }): Promise<boolean> {
  const f = a.fetchImpl || fetch;
  const res = await f(dejavooUrls(a.env).cancel, { method: "POST", headers: { Authorization: a.hppToken } });
  const body = await readJson(res);
  return res.ok && str(body.responseCode) === "200";
}

export interface TransactResult {
  approved: boolean;
  message: string;
  transactionId: string;
  rrn: string;
  amountCents: number;
}

/** iPOS Transact follow-up on an original sale: 2 = void (batch still open),
 *  3 = refund (settled). Empty amount = the whole original amount; never 0. */
export async function transact(a: {
  env: DejavooEnv; token: string; tpn: string; referenceId: string;
  type: 2 | 3; rrn: string; amountCents?: number | null; fetchImpl?: FetchLike;
}): Promise<TransactResult> {
  const f = a.fetchImpl || fetch;
  const amt = a.amountCents && a.amountCents > 0 ? String(Math.round(a.amountCents)) : "";
  const res = await f(dejavooUrls(a.env).transact, {
    method: "POST",
    headers: { "Content-Type": "application/json", token: a.token },
    body: JSON.stringify({
      merchantAuthentication: { merchantId: a.tpn, transactionReferenceId: a.referenceId },
      transactionRequest: { transactionType: a.type, rrn: a.rrn, amount: amt },
    }),
  });
  const body = await readJson(res);
  const r = (body.iposhpresponse || body.iposHPResponse || body.data) as Record<string, unknown> | undefined;
  if (str(r?.responseCode) !== "200") console.log(`[dejavoo] transact answer ${res.status}: ${JSON.stringify(body).slice(0, 700)}`);
  if (!r) throw new DejavooError(errorText(body, `transaction failed (${res.status})`), res.status);
  return {
    approved: str(r.responseCode) === "200",
    message: str(r.errResponseMessage) || str(r.responseMessage),
    transactionId: str(r.transactionId),
    rrn: str(r.rrn),
    // iPOS Transact amounts are cents.
    amountCents: parseInt(str(r.amount), 10) || 0,
  };
}
