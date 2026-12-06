import { NextRequest, NextResponse } from "next/server";
import { requireAuth, serviceClient } from "@/lib/api-auth";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { checkAdminUpdate, orgSmsEnabled } from "@/lib/org-sms";

export const dynamic = "force-dynamic";

/**
 * Platform admin only (lib/org-sms.ts). GET → every business's texting
 * sign-up; POST {orgId, status, subaccount_sid, messaging_service_sid,
 * phone_number, admin_note} → record where it stands. The admin does the
 * Twilio side by hand (subaccount, brand, campaign, buying the number) and
 * pastes the result here; this route calls nothing at Twilio.
 */
async function admin(req: NextRequest) {
  const user = await requireAuth(req);
  if (user instanceof NextResponse) return user;
  if (!isPlatformAdmin(user.email)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!orgSmsEnabled()) return NextResponse.json({ error: "ORG_SMS_NUMBERS is off." }, { status: 404 });
  return user;
}

export async function GET(req: NextRequest) {
  const user = await admin(req);
  if (user instanceof NextResponse) return user;
  const sb = serviceClient();
  const { data, error } = await sb.from("org_texting").select("*").order("requested_at", { ascending: false });
  if (error) return NextResponse.json({ error: "org_texting is missing: run 20261206_org_texting_numbers.sql." }, { status: 503 });
  const ids = (data || []).map((r: { org_id: string }) => r.org_id);
  const { data: orgs } = ids.length ? await sb.from("organizations").select("id, name").in("id", ids) : { data: [] };
  const names = new Map((orgs || []).map((o: { id: string; name: string | null }) => [o.id, o.name || ""]));
  return NextResponse.json({ rows: (data || []).map((r: { org_id: string }) => ({ ...r, org_name: names.get(r.org_id) || "" })) });
}

export async function POST(req: NextRequest) {
  const user = await admin(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const orgId = typeof body.orgId === "string" ? body.orgId : "";
  if (!orgId) return NextResponse.json({ error: "orgId is required." }, { status: 400 });
  const c = checkAdminUpdate(body);
  if (!c.ok) return NextResponse.json({ error: c.error }, { status: 400 });
  const { error } = await serviceClient()
    .from("org_texting")
    .upsert({ org_id: orgId, ...c.patch, updated_at: new Date().toISOString() }, { onConflict: "org_id" });
  // Unique indexes: one business per number / subaccount.
  if (error) return NextResponse.json({ error: error.code === "23505" ? "That number or subaccount is already on another business." : "Couldn't save." }, { status: error.code === "23505" ? 409 : 500 });
  return NextResponse.json({ ok: true });
}
