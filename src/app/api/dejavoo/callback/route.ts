import { NextRequest, NextResponse } from "next/server";
import { serviceClient } from "@/lib/api-auth";
import { callbackSecretOk, confirmDejavooAttempt, loadAttempt } from "@/lib/dejavoo-payments";

export const dynamic = "force-dynamic";

/**
 * iPOSpays' server-to-server result (HPP notifyByPOST → postAPI). It must
 * carry the per-link secret Creed gave that link (authHeader; stored only as a
 * SHA-256), and even then its body is not believed: confirmDejavooAttempt asks
 * iPOSpays (queryPaymentStatus) and records only a paid, matching answer,
 * through fulfillJobPayment (idempotent on "dv_<reference>").
 * 500 on a recording failure so iPOSpays can retry.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try { body = (await req.json()) as Record<string, unknown>; } catch { /* */ }
  const inner = (body.iposHPResponse || body.iposhpresponse || body) as Record<string, unknown>;
  const ref = String(inner?.transactionReferenceId ?? body.transactionReferenceId ?? "");
  const supabase = serviceClient();
  const attempt = ref ? await loadAttempt(supabase, ref) : null;
  if (!attempt) return NextResponse.json({ error: "unknown reference" }, { status: 404 });

  // Where iPOSpays puts authHeader isn't pinned down in the docs: accept it
  // as Authorization, authHeader or token.
  const secret = req.headers.get("authorization") || req.headers.get("authheader") || req.headers.get("token");
  if (!callbackSecretOk(secret, attempt.callback_secret_hash)) {
    console.error("[dejavoo-callback] bad secret for", ref);
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const r = await confirmDejavooAttempt(supabase, ref, { source: "dejavoo-callback", attempt });
    if (r.state === "unavailable") return NextResponse.json({ ok: false, state: r.state }, { status: 503 });
    return NextResponse.json({ ok: true, state: r.state });
  } catch (e) {
    console.error("[dejavoo-callback]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "record failed" }, { status: 500 });
  }
}
