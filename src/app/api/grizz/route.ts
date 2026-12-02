import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { callClaude } from "@/lib/anthropic-server";
import { runTool, TOOLS, type AgentCtx } from "@/lib/agent/server";
import { memoryLimit } from "@/lib/rate-limit";
import { localNow, readBookingSettings } from "@/lib/booking";
import { grizzStep } from "@/lib/grizz/step";
import { DAILY_CALLS, MAX_BODY_CHARS, grizzScopes } from "@/lib/grizz/turn";

export const dynamic = "force-dynamic";
// One model call + a few lookups per request; the phone loops.
export const maxDuration = 120;

/**
 * Ask Grizz — the in-app assistant (phase 1: read-only). One STEP per call:
 * the phone posts the transcript, gets back the model's turn plus the results
 * of any lookups it asked for, and posts again until `done`.
 *
 * Who: a signed-in owner or manager (requireOwner). The business ALWAYS comes
 * from their profile; nothing in the request can name another one. Lookups
 * run through the agent API's runTool with read scopes only (lib/grizz).
 */
export async function POST(req: NextRequest) {
  const prof = await requireOwner(req);
  if (prof instanceof NextResponse) return prof;
  if (!process.env.ANTHROPIC_API_KEY) return NextResponse.json({ error: "ai_down" }, { status: 503 });

  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return NextResponse.json({ error: "too_long" }, { status: 413 });
  let body: { messages?: unknown; lang?: unknown };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }); }

  // A burst on this server instance, then the durable cap: this person's
  // Grizz calls in the last 24 h, counted from the AI usage log.
  if (!memoryLimit(`grizz-step:${prof.userId}`, 30, 60_000)) return NextResponse.json({ error: "busy" }, { status: 429 });
  const sb = serviceClient();
  const orgId = prof.orgId as string;
  const [used, org, me] = await Promise.all([
    sb.from("ai_usage").select("id", { count: "exact", head: true })
      .eq("user_id", prof.userId).eq("call_type", "grizz").gte("created_at", new Date(Date.now() - 86_400_000).toISOString()),
    sb.from("organizations").select("name, booking_tz").eq("id", orgId).maybeSingle(),
    sb.from("profiles").select("name").eq("id", prof.userId).maybeSingle(),
  ]);
  if ((used.count || 0) >= DAILY_CALLS) return NextResponse.json({ error: "daily_limit" }, { status: 429 });

  const orgRow = (org.data || {}) as { name?: string | null; booking_tz?: string | null };
  const tz = readBookingSettings(orgRow as Record<string, unknown>).tz;
  const now = new Date();
  const ctx: AgentCtx = { supabase: sb, orgId, keyId: null, userId: prof.userId, scopes: grizzScopes(prof.role) };

  const out = await grizzStep({
    ctx,
    messages: body.messages,
    facts: {
      bizName: String(orgRow.name || "").slice(0, 80),
      userName: String((me.data as { name?: string | null } | null)?.name || "").trim().split(/\s+/)[0]?.slice(0, 40) || "",
      today: localNow(now, tz).date,
      weekday: new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(now),
      tz,
      lang: body.lang === "es" ? "es" : "en",
    },
  }, { callClaude, runTool, tools: TOOLS });

  if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status });
  return NextResponse.json({ assistant: out.assistant, toolResults: out.toolResults, done: out.done });
}
