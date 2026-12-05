import { NextRequest, NextResponse } from "next/server";
import { getAuthedProfile } from "@/lib/api-auth";
import { callClaude } from "@/lib/anthropic-server";

export const dynamic = "force-dynamic";
// A quote parse writes up to 32K tokens and can take minutes; say so
// explicitly rather than lean on the platform default (15s off Fluid compute
// would fail every parse). callClaude streams the long ones and stops at its
// own deadline inside this limit, returning the partial reply.
export const maxDuration = 300;

// Defense-in-depth on top of auth: cap the work a single call can request so a
// compromised/abusive session can't run up the Anthropic bill, and never let
// the caller pick a non-Claude model.
const MAX_TOKENS_CEILING = 32000;
const MAX_BODY_BYTES = 6_000_000; // inspection pages ride as base64 image blocks

export async function POST(req: NextRequest) {
  // Previously this was an OPEN proxy to Anthropic with our key — anyone could
  // use it as a free, uncapped Claude. Require a logged-in session.
  // And a member of a business (2.0 sweep): a brand-new signup with no
  // business or a pending joiner could use it, and usage was charged to the
  // org the CLIENT named in x-creed-org. Now it's always the caller's own.
  const auth = await getAuthedProfile(req);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!auth.orgId) return NextResponse.json({ error: "Join or create a business first" }, { status: 403 });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "ANTHROPIC_API_KEY not configured" }, { status: 500 });
  }
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Request too large" }, { status: 413 });
    }
    const body = JSON.parse(raw) as { model?: unknown; max_tokens?: unknown; [k: string]: unknown };

    if (typeof body.model !== "string" || !body.model.startsWith("claude-")) {
      return NextResponse.json({ error: "Unsupported model" }, { status: 400 });
    }
    if (typeof body.max_tokens === "number") {
      body.max_tokens = Math.min(body.max_tokens, MAX_TOKENS_CEILING);
    }

    const { data } = await callClaude(body, {
      orgId: auth.orgId,
      userId: auth.userId,
      callType: req.headers.get("x-creed-call-type") || "other",
    });

    // Preserve the prior contract (client inspects the JSON body itself).
    return NextResponse.json(data);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
