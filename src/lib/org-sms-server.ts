/**
 * Server side of per-business texting numbers (lib/org-sms.ts). Every read
 * is best-effort: with the flag off, before the migration
 * (20261206_org_texting_numbers.sql) runs, or on any error, the answer is
 * "use Creed's shared sender", which is how texting works today.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { orgSmsEnabled, smsSenderFor, orgForNumber, type OrgTexting, type SmsSender } from "./org-sms";

const COLS = "org_id, status, subaccount_sid, messaging_service_sid, phone_number";

/** The business's own sender when it has an approved number, else null
 *  (sendSms then uses Creed's shared one). */
export async function orgSmsSender(supabase: SupabaseClient, orgId: string | null | undefined): Promise<SmsSender | null> {
  if (!orgId || !orgSmsEnabled()) return null;
  try {
    const { data, error } = await supabase.from("org_texting").select(COLS).eq("org_id", orgId).maybeSingle();
    if (error || !data) return null;
    const s = smsSenderFor(data as OrgTexting);
    return s?.own ? s : null;
  } catch {
    return null;
  }
}

/** The business whose own number an incoming text was sent to, or null. */
export async function orgByTextingNumber(supabase: SupabaseClient, to: string): Promise<(OrgTexting & { org_id: string }) | null> {
  if (!orgSmsEnabled() || !to) return null;
  try {
    const { data, error } = await supabase.from("org_texting").select(COLS).eq("status", "approved").not("phone_number", "is", null);
    if (error || !data) return null;
    return orgForNumber(to, data as (OrgTexting & { org_id: string })[]);
  } catch {
    return null;
  }
}

/**
 * Twilio signs a webhook with the auth token of the account that owns the
 * number, so texts to a business's own number are signed with ITS
 * subaccount's token. Creed's main credentials can read it (GET the
 * subaccount); kept in memory for 10 minutes rather than stored.
 */
const tokenCache = new Map<string, { token: string; at: number }>();
export async function subaccountAuthToken(subSid: string): Promise<string | null> {
  const hit = tokenCache.get(subSid);
  if (hit && Date.now() - hit.at < 600_000) return hit.token;
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token || !/^AC[0-9a-f]{32}$/i.test(subSid)) return null;
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${subSid}.json`, {
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}` },
    });
    if (!res.ok) return null;
    const t = ((await res.json()) as { auth_token?: string }).auth_token;
    if (!t) return null;
    tokenCache.set(subSid, { token: t, at: Date.now() });
    return t;
  } catch {
    return null;
  }
}

/** Check a Twilio webhook's signature: Creed's main token, else (when the
 *  request names one of OUR businesses' subaccounts) that subaccount's. */
export async function validTwilioRequest(
  supabase: SupabaseClient,
  check: (token: string | undefined) => boolean,
  accountSid: string | undefined,
): Promise<boolean> {
  if (check(process.env.TWILIO_AUTH_TOKEN)) return true;
  if (!orgSmsEnabled() || !accountSid || accountSid === process.env.TWILIO_ACCOUNT_SID) return false;
  try {
    const { data } = await supabase.from("org_texting").select("org_id").eq("subaccount_sid", accountSid).limit(1);
    if (!data?.length) return false;
  } catch {
    return false;
  }
  const t = await subaccountAuthToken(accountSid);
  return !!t && check(t);
}
