import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { canApply, checkApplication, orgSmsEnabled, readTextingStatus } from "@/lib/org-sms";

export const dynamic = "force-dynamic";

/**
 * "Get a texting number" (lib/org-sms.ts). GET → this business's status;
 * POST → save its registration details (brand + campaign info) for review.
 * Nothing is sent to Twilio here: no number is bought and nothing is filed.
 * The platform admin registers the business in Twilio and records the result
 * (/api/texting/admin). Owner only (it's filed in the business's name).
 * Off unless ORG_SMS_NUMBERS=1; before the migration the table is missing and
 * GET says so.
 */
export async function GET(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  if (!orgSmsEnabled()) return NextResponse.json({ enabled: false });
  const { data, error } = await serviceClient()
    .from("org_texting")
    .select("status, brand_type, application, requested_at, phone_number, admin_note")
    .eq("org_id", prof.orgId)
    .maybeSingle();
  if (error) return NextResponse.json({ enabled: true, ready: false });
  const row = data as { status?: string; brand_type?: string | null; application?: unknown; requested_at?: string | null; phone_number?: string | null; admin_note?: string | null } | null;
  return NextResponse.json({
    enabled: true,
    ready: true,
    status: readTextingStatus(row?.status),
    brandType: row?.brand_type || null,
    application: row?.application || null,
    requestedAt: row?.requested_at || null,
    number: row?.phone_number || null,
    note: row?.admin_note || null,
  });
}

export async function POST(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  if (prof.role !== "owner") return NextResponse.json({ error: "Only the business owner can sign up for a texting number." }, { status: 403 });
  if (!orgSmsEnabled()) return NextResponse.json({ error: "Texting numbers aren't open yet." }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const { app, missing } = checkApplication(body);
  if (missing.length) return NextResponse.json({ error: "Some details are missing.", missing }, { status: 400 });

  const sb = serviceClient();
  const { data: cur, error: readErr } = await sb.from("org_texting").select("status").eq("org_id", prof.orgId).maybeSingle();
  if (readErr) return NextResponse.json({ error: "Texting numbers aren't set up yet." }, { status: 503 });
  if (cur && !canApply((cur as { status?: string }).status)) {
    return NextResponse.json({ error: "Your sign-up is already in review." }, { status: 409 });
  }
  const now = new Date().toISOString();
  const { error } = await sb.from("org_texting").upsert({
    org_id: prof.orgId,
    status: "requested",
    brand_type: app.brandType,
    application: { ...app, submittedBy: prof.userId },
    requested_at: now,
    admin_note: null,
    updated_at: now,
  }, { onConflict: "org_id" });
  if (error) return NextResponse.json({ error: "Couldn't save your sign-up." }, { status: 500 });
  return NextResponse.json({ ok: true, status: "requested" });
}
