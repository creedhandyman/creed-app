/**
 * A business's card-processor credentials (Dejavoo / iPOSpays), server side
 * only. Stored in `org_payment_processors` (RLS on, no client policies, so the
 * browser can never read the table) and AES-256-GCM encrypted with the Vercel
 * env `PROCESSOR_CREDS_KEY`. No fallback key: unset = Dejavoo is off and the
 * settings screen says so. Changing the key makes saved credentials unreadable
 * (the owner re-enters them).
 *
 * The iPOSpays auth token (a JWT minted from the API + secret key) is cached on
 * the same row, encrypted too, and re-minted 30 minutes before it expires. It
 * is never sent to the browser.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { mintToken, type DejavooEnv, type FetchLike } from "./dejavoo";

export const credsKeyConfigured = () => !!process.env.PROCESSOR_CREDS_KEY;

function key(): Buffer {
  const raw = process.env.PROCESSOR_CREDS_KEY;
  if (!raw) throw new Error("PROCESSOR_CREDS_KEY is not set");
  return createHash("sha256").update(`creed-processor-creds:${raw}`).digest();
}

const b64u = (b: Buffer) => b.toString("base64url");

export function encryptCred(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `p1.${b64u(iv)}.${b64u(c.getAuthTag())}.${b64u(ct)}`;
}

export function decryptCred(enc: string | null | undefined): string | null {
  if (!enc) return null;
  const [v, iv, tag, ct] = enc.split(".");
  if (v !== "p1" || !iv || !tag || !ct) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Last 4 characters, for "saved · ends in 1234". */
export const last4 = (s: string) => s.slice(-4);

export interface DejavooCreds {
  orgId: string;
  env: DejavooEnv;
  tpn: string;
  apiKey: string;
  secretKey: string;
  ecomToken: string;
  enabled: boolean;
  jwt: string | null;
  jwtExpiresAt: number | null;
}

export const PROCESSOR_COLUMNS =
  "org_id, processor, environment, tpn, api_key_enc, secret_key_enc, ecom_token_enc, api_key_last4, ecom_token_last4, enabled, jwt_enc, jwt_expires_at, updated_at";

export interface ProcessorRow {
  org_id: string;
  processor?: string | null;
  environment?: string | null;
  tpn?: string | null;
  api_key_enc?: string | null;
  secret_key_enc?: string | null;
  ecom_token_enc?: string | null;
  api_key_last4?: string | null;
  ecom_token_last4?: string | null;
  enabled?: boolean | null;
  jwt_enc?: string | null;
  jwt_expires_at?: string | null;
  updated_at?: string | null;
}

/** The row, or null when there is none / the table isn't there yet. */
export async function loadProcessorRow(supabase: SupabaseClient, orgId: string): Promise<ProcessorRow | null> {
  const { data, error } = await supabase
    .from("org_payment_processors").select(PROCESSOR_COLUMNS)
    .eq("org_id", orgId).eq("processor", "dejavoo").maybeSingle();
  if (error || !data) return null;
  return data as ProcessorRow;
}

/** Decrypted credentials, or null when any piece is missing / unreadable. */
export function credsFromRow(row: ProcessorRow | null): DejavooCreds | null {
  if (!row || !credsKeyConfigured()) return null;
  const apiKey = decryptCred(row.api_key_enc);
  const secretKey = decryptCred(row.secret_key_enc);
  const ecomToken = decryptCred(row.ecom_token_enc);
  if (!row.tpn || !apiKey || !secretKey || !ecomToken) return null;
  const exp = row.jwt_expires_at ? Date.parse(row.jwt_expires_at) : NaN;
  return {
    orgId: row.org_id,
    env: row.environment === "live" ? "live" : "sandbox",
    tpn: row.tpn,
    apiKey, secretKey, ecomToken,
    enabled: row.enabled === true,
    jwt: decryptCred(row.jwt_enc),
    jwtExpiresAt: Number.isFinite(exp) ? exp : null,
  };
}

/** The business's Dejavoo credentials when Dejavoo is switched ON and complete;
 *  null otherwise (no row, switched off, table missing, key unset). Callers
 *  then use Stripe exactly as before. */
export async function activeDejavoo(supabase: SupabaseClient, orgId: string): Promise<DejavooCreds | null> {
  try {
    const c = credsFromRow(await loadProcessorRow(supabase, orgId));
    return c && c.enabled ? c : null;
  } catch (e) {
    console.error("[processor-creds] load failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Re-mint this long before the token expires. */
const REFRESH_MS = 30 * 60_000;

/** A valid iPOSpays auth token for these credentials: the cached one, or a
 *  fresh one (cached back on the row, encrypted). */
export async function hppToken(
  supabase: SupabaseClient,
  c: DejavooCreds,
  opts: { fetchImpl?: FetchLike; now?: number; forceNew?: boolean } = {},
): Promise<string> {
  const now = opts.now ?? Date.now();
  if (!opts.forceNew && c.jwt && c.jwtExpiresAt && c.jwtExpiresAt - REFRESH_MS > now) return c.jwt;
  const { token, expiresAt } = await mintToken({ env: c.env, apiKey: c.apiKey, secretKey: c.secretKey, fetchImpl: opts.fetchImpl, now });
  c.jwt = token;
  c.jwtExpiresAt = expiresAt;
  try {
    await supabase.from("org_payment_processors")
      .update({ jwt_enc: encryptCred(token), jwt_expires_at: new Date(expiresAt).toISOString() })
      .eq("org_id", c.orgId).eq("processor", "dejavoo");
  } catch { /* the cache is a nicety; the token still works */ }
  return token;
}
