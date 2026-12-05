import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import {
  credsFromRow, credsKeyConfigured, encryptCred, hppToken, last4, loadProcessorRow,
} from "@/lib/processor-creds";
import { DejavooError, isTpn, newReferenceId, queryStatus } from "@/lib/dejavoo";

export const dynamic = "force-dynamic";

/**
 * Ops → Settings → Payments: the business's Dejavoo (iPOSpays) credentials.
 * Secrets go in once and never come back out: GET answers only "saved, ends in
 * 1234". Saving and switching on are owner-only; a manager can see the state
 * and run Test connection. Everything is stored encrypted (lib/processor-creds).
 */

async function state(orgId: string) {
  const supabase = serviceClient();
  const { error: tblErr } = await supabase.from("org_payment_processors").select("org_id").limit(1);
  const row = tblErr ? null : await loadProcessorRow(supabase, orgId);
  return {
    keyConfigured: credsKeyConfigured(),
    setup: !tblErr,
    saved: row ? {
      enabled: row.enabled === true,
      environment: row.environment === "live" ? "live" : "sandbox",
      tpn: row.tpn || "",
      apiKeyLast4: row.api_key_last4 || (row.api_key_enc ? "••••" : ""),
      hasSecretKey: !!row.secret_key_enc,
      ecomTokenLast4: row.ecom_token_last4 || (row.ecom_token_enc ? "••••" : ""),
      // Saved under a different PROCESSOR_CREDS_KEY (or damaged): re-enter.
      readable: !!credsFromRow(row),
      updatedAt: row.updated_at || null,
    } : null,
  };
}

export async function GET(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  return NextResponse.json(await state(prof.orgId!));
}

const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export async function POST(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  const orgId = prof.orgId!;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const supabase = serviceClient();

  if (body.action === "test") return test(orgId);

  if (prof.role !== "owner") return NextResponse.json({ error: "Only the owner can change payment settings" }, { status: 403 });
  if (!credsKeyConfigured()) {
    return NextResponse.json({ error: "Card processor encryption isn't set up on the server yet (PROCESSOR_CREDS_KEY)." }, { status: 503 });
  }

  const existing = await loadProcessorRow(supabase, orgId);
  const tpn = clean(body.tpn).replace(/\s/g, "") || existing?.tpn || "";
  if (tpn && !isTpn(tpn)) return NextResponse.json({ error: "The TPN is the 12-digit number from iPOSpays." }, { status: 400 });
  const environment = body.environment === "live" ? "live" : body.environment === "sandbox" ? "sandbox" : (existing?.environment === "live" ? "live" : "sandbox");
  const apiKey = clean(body.apiKey);
  const secretKey = clean(body.secretKey);
  const ecomToken = clean(body.ecomToken);
  for (const [v, name] of [[apiKey, "API key"], [secretKey, "Secret key"], [ecomToken, "Ecom token"]] as const) {
    if (v && (v.length < 8 || v.length > 4000)) return NextResponse.json({ error: `That ${name} doesn't look right.` }, { status: 400 });
  }

  const row: Record<string, unknown> = {
    org_id: orgId,
    processor: "dejavoo",
    environment,
    tpn: tpn || null,
    updated_by: prof.userId,
    updated_at: new Date().toISOString(),
  };
  if (apiKey) { row.api_key_enc = encryptCred(apiKey); row.api_key_last4 = last4(apiKey); }
  if (secretKey) row.secret_key_enc = encryptCred(secretKey);
  if (ecomToken) { row.ecom_token_enc = encryptCred(ecomToken); row.ecom_token_last4 = last4(ecomToken); }
  // New keys or another environment: the cached auth token no longer fits.
  if (apiKey || secretKey || environment !== existing?.environment) { row.jwt_enc = null; row.jwt_expires_at = null; }

  const wantOn = typeof body.enabled === "boolean" ? body.enabled : existing?.enabled === true;
  if (wantOn) {
    const complete = tpn
      && (apiKey || existing?.api_key_enc) && (secretKey || existing?.secret_key_enc) && (ecomToken || existing?.ecom_token_enc);
    if (!complete) return NextResponse.json({ error: "Enter the TPN, API key, Secret key and Ecom token before turning Dejavoo on." }, { status: 400 });
  }
  row.enabled = wantOn;

  const { error } = await supabase.from("org_payment_processors").upsert(row, { onConflict: "org_id,processor" });
  if (error) {
    const missing = /org_payment_processors|does not exist/i.test(error.message);
    return NextResponse.json({ error: missing ? "The payments database update hasn't been run yet." : "Couldn't save — try again." }, { status: missing ? 503 : 500 });
  }
  if (wantOn) {
    const after = credsFromRow(await loadProcessorRow(supabase, orgId));
    if (!after) {
      await supabase.from("org_payment_processors").update({ enabled: false }).eq("org_id", orgId).eq("processor", "dejavoo");
      return NextResponse.json({ error: "Saved credentials can't be read back — enter all three keys again." }, { status: 400 });
    }
  }
  // Which processor the app's pay buttons follow (no secret in it).
  await supabase.from("organizations").update({ card_processor: wantOn ? "dejavoo" : "stripe" }).eq("id", orgId)
    .then(({ error: e }) => { if (e) console.error("[dejavoo-settings] card_processor:", e.message); });

  return NextResponse.json({ ok: true, ...(await state(orgId)) });
}

/** Test connection: mint an auth token (API + secret key), then ask
 *  queryPaymentStatus about a reference that doesn't exist (Ecom token + TPN).
 *  Moves no money. */
async function test(orgId: string) {
  const supabase = serviceClient();
  const creds = credsFromRow(await loadProcessorRow(supabase, orgId));
  if (!creds) return NextResponse.json({ error: "Save the TPN and all three keys first." }, { status: 400 });
  const out: { auth: "ok" | "failed"; authMessage?: string; ecom: "ok" | "refused" | "unknown"; ecomMessage?: string; environment: string } =
    { auth: "failed", ecom: "unknown", environment: creds.env };
  try {
    await hppToken(supabase, creds, { forceNew: true });
    out.auth = "ok";
  } catch (e) {
    out.authMessage = e instanceof Error ? e.message.slice(0, 160) : "failed";
  }
  try {
    await queryStatus({ env: creds.env, ecomToken: creds.ecomToken, tpn: creds.tpn, referenceId: newReferenceId() });
    out.ecom = "ok";
  } catch (e) {
    if (e instanceof DejavooError && (e.status === 401 || e.status === 403)) out.ecom = "refused";
    out.ecomMessage = e instanceof Error ? e.message.slice(0, 160) : "failed";
  }
  return NextResponse.json(out);
}
