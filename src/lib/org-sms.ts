/**
 * A texting number for each business (plan: "Creed texting plan: a Twilio
 * number for each business", 2026-11-10). Today every business shares Creed's
 * one Twilio number; carriers want the business named in a text, the one the
 * customer agreed to, and the one registered on the number to match, and a
 * STOP to the shared number silences every business for that person.
 *
 * The setup Twilio recommends for software like Creed (an "ISV"): one Twilio
 * SUBACCOUNT per business under Creed's account, holding that business's own
 * A2P 10DLC brand, campaign, Messaging Service and local number.
 *
 * What this module decides (PURE, tested in org-sms.test.ts):
 *   - whether the feature is on (`ORG_SMS_NUMBERS=1`, off by default);
 *   - which Twilio account / Messaging Service an automatic text goes from
 *     (the business's own once approved, else Creed's shared one, as today);
 *   - the sign-up form's rules (what a brand registration needs, with or
 *     without an EIN);
 *   - which business an incoming text belongs to when it was sent to a
 *     business's own number.
 *
 * Only AUTOMATIC texts use Twilio (owner rule 2026-11-10). Owners still text
 * customers by hand from their own phones.
 *
 * Nothing here buys a number or files a registration: the platform admin
 * does that in Twilio and records the result (see /api/texting/admin).
 */

/** Plain status a business sees. */
export type TextingStatus = "none" | "requested" | "in_review" | "approved" | "needs_fix" | "off";

export const TEXTING_STATUSES: TextingStatus[] = ["none", "requested", "in_review", "approved", "needs_fix", "off"];

/** A row of org_texting (migration 20261206_org_texting_numbers.sql). */
export interface OrgTexting {
  status?: string | null;
  /** The business's Twilio subaccount (AC...). */
  subaccount_sid?: string | null;
  /** Its Messaging Service (MG...), which carries the 10DLC campaign. */
  messaging_service_sid?: string | null;
  /** Its own number, E.164. */
  phone_number?: string | null;
}

export const orgSmsEnabled = (env: Record<string, string | undefined> = process.env) => env.ORG_SMS_NUMBERS === "1";

export function readTextingStatus(v: unknown): TextingStatus {
  return TEXTING_STATUSES.includes(v as TextingStatus) ? (v as TextingStatus) : "none";
}

const SID = { account: /^AC[0-9a-f]{32}$/i, service: /^MG[0-9a-f]{32}$/i };

/** True when this business sends from its own number: feature on, status
 *  approved, and a valid subaccount + Messaging Service recorded. Anything
 *  less falls back to Creed's shared sender, exactly as before. */
export function orgSenderReady(org: OrgTexting | null | undefined, enabled: boolean): boolean {
  if (!enabled || !org) return false;
  if (readTextingStatus(org.status) !== "approved") return false;
  return SID.account.test(org.subaccount_sid || "") && SID.service.test(org.messaging_service_sid || "");
}

/** Who a text is sent as. `accountSid` goes in the Twilio URL; Creed's main
 *  credentials authenticate for its subaccounts too. */
export interface SmsSender { accountSid: string; messagingServiceSid?: string; from?: string; own: boolean }

export function smsSenderFor(
  org: OrgTexting | null | undefined,
  env: Record<string, string | undefined> = process.env,
): SmsSender | null {
  if (orgSenderReady(org, orgSmsEnabled(env))) {
    return { accountSid: org!.subaccount_sid as string, messagingServiceSid: org!.messaging_service_sid as string, own: true };
  }
  const sid = env.TWILIO_ACCOUNT_SID;
  if (!sid) return null;
  if (env.TWILIO_MESSAGING_SERVICE_SID) return { accountSid: sid, messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID, own: false };
  if (env.TWILIO_FROM_NUMBER) return { accountSid: sid, from: env.TWILIO_FROM_NUMBER, own: false };
  return null;
}

// ── Sign-up (brand + campaign registration details) ─────────────────────

export type BrandType = "standard" | "sole_prop";

export interface TextingApplication {
  brandType: BrandType;
  legalName: string;
  /** Business name customers know (DBA); defaults to legalName. */
  brandName?: string;
  ein?: string;
  businessType?: string;
  website?: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  contactName: string;
  contactTitle?: string;
  contactEmail: string;
  /** The owner's own cell. For a sole proprietor this gets the YES code, so it
   *  can't be a Twilio / internet number. */
  contactPhone: string;
  /** Area code wanted for the number. */
  areaCode?: string;
  /** How customers agree to texts (shown to the campaign reviewers). */
  optInHow: string;
  agreed: boolean;
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const digits = (v: unknown) => str(v).replace(/\D/g, "");

/** Clean an application from the form and list what's missing. */
export function checkApplication(raw: Record<string, unknown>): { app: TextingApplication; missing: string[] } {
  const brandType: BrandType = raw.brandType === "sole_prop" ? "sole_prop" : "standard";
  const app: TextingApplication = {
    brandType,
    legalName: str(raw.legalName),
    brandName: str(raw.brandName) || undefined,
    ein: brandType === "standard" ? digits(raw.ein) || undefined : undefined,
    businessType: str(raw.businessType, 60) || undefined,
    website: str(raw.website) || undefined,
    street: str(raw.street),
    city: str(raw.city, 80),
    state: str(raw.state, 2).toUpperCase(),
    zip: digits(raw.zip).slice(0, 5),
    contactName: str(raw.contactName),
    contactTitle: str(raw.contactTitle, 80) || undefined,
    contactEmail: str(raw.contactEmail),
    contactPhone: digits(raw.contactPhone).replace(/^1(?=\d{10}$)/, ""),
    areaCode: digits(raw.areaCode).slice(0, 3) || undefined,
    optInHow: str(raw.optInHow, 600),
    agreed: raw.agreed === true,
  };
  const missing: string[] = [];
  if (!app.legalName) missing.push("legalName");
  if (brandType === "standard" && (app.ein || "").length !== 9) missing.push("ein");
  if (!app.street) missing.push("street");
  if (!app.city) missing.push("city");
  if (!/^[A-Z]{2}$/.test(app.state)) missing.push("state");
  if (app.zip.length !== 5) missing.push("zip");
  if (!app.contactName) missing.push("contactName");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(app.contactEmail)) missing.push("contactEmail");
  if (app.contactPhone.length !== 10) missing.push("contactPhone");
  if (app.areaCode && app.areaCode.length !== 3) missing.push("areaCode");
  if (app.optInHow.length < 20) missing.push("optInHow");
  if (!app.agreed) missing.push("agreed");
  return { app, missing };
}

/** Starter wording for "how do customers agree to texts?". */
export function defaultOptInHow(business: string): string {
  const b = business.trim() || "our business";
  return `Customers check a box agreeing to texts from ${b} when they request a quote on our website or Creed request form, or tell us in person and we note it on their customer record. Texts are appointment reminders, quote and invoice links, and replies. Reply STOP to opt out, HELP for help.`;
}

// ── Incoming texts to a business's own number ───────────────────────────

/** Normalized last 10 digits, for comparing numbers. */
export const last10 = (p: string | null | undefined) => (p || "").replace(/\D/g, "").slice(-10);

/** The business that owns the number a text was sent to, or null (Creed's
 *  shared number, or a number no business has). */
export function orgForNumber(to: string, orgs: (OrgTexting & { org_id: string })[]): (OrgTexting & { org_id: string }) | null {
  const d = last10(to);
  if (d.length !== 10) return null;
  return orgs.find((o) => last10(o.phone_number) === d) || null;
}

/** A business may (re)submit its sign-up only before it's in Twilio review,
 *  or when asked to fix something. */
export const canApply = (status: unknown) => ["none", "requested", "needs_fix", "off"].includes(readTextingStatus(status));

/** What the platform admin records for a business (/api/texting/admin).
 *  "approved" needs a valid subaccount, Messaging Service and number, so a
 *  half-filled approval can never send from the wrong account. */
export function checkAdminUpdate(raw: Record<string, unknown>):
  { ok: true; patch: { status: TextingStatus; subaccount_sid: string | null; messaging_service_sid: string | null; phone_number: string | null; admin_note: string | null } }
  | { ok: false; error: string } {
  const status = readTextingStatus(raw.status);
  const sub = str(raw.subaccount_sid, 40) || null;
  const svc = str(raw.messaging_service_sid, 40) || null;
  const d = digits(raw.phone_number).replace(/^1(?=\d{10}$)/, "");
  const phone = d ? (d.length === 10 ? `+1${d}` : "") : null;
  if (phone === "") return { ok: false, error: "The number must be a 10-digit US number." };
  if (sub && !SID.account.test(sub)) return { ok: false, error: "Subaccount SID should start with AC and be 34 characters." };
  if (svc && !SID.service.test(svc)) return { ok: false, error: "Messaging Service SID should start with MG and be 34 characters." };
  if (status === "approved" && (!sub || !svc || !phone)) {
    return { ok: false, error: "Approved needs the subaccount SID, the Messaging Service SID and the number." };
  }
  return { ok: true, patch: { status, subaccount_sid: sub, messaging_service_sid: svc, phone_number: phone, admin_note: str(raw.admin_note, 500) || null } };
}
