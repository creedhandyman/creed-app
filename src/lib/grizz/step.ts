/**
 * Ask Grizz — one server step: ONE model call, then the lookups it asked for.
 * The phone calls /api/grizz in a loop (it shows "Checking the schedule…"
 * between steps) until `done`. Nothing is stored: the phone holds the
 * transcript and sends it back each time.
 *
 * Lookups go through the agent API's `runTool` (scope → rate limit → tool →
 * activity log), so Grizz in the app and an outside assistant share one set
 * of tools and rules. Phase 1 is read-only: a tool that isn't in
 * GRIZZ_READ_TOOLS is answered with an error and never run.
 *
 * The model caller and tool runner are passed in, so the rules here are
 * tested with fakes (grizz-step.test.ts).
 */
import type { AgentCtx, ToolResult } from "../agent/server";
import type { AiUsageLog } from "../ai-usage";
import {
  GRIZZ_EFFORT, GRIZZ_MAX_TOKENS, GRIZZ_MODEL, cleanMessages, grizzTools, isGrizzTool, systemPrompt, toolResultBlock, toolUses,
  type Block, type PromptFacts, type ToolDefLike, type ToolResultBlock,
} from "./turn";

export interface StepDeps {
  callClaude: (body: Record<string, unknown>, log: AiUsageLog) => Promise<{ status: number; data: Record<string, unknown> }>;
  runTool: (ctx: AgentCtx, name: string, args: unknown, via: "grizz") => Promise<ToolResult>;
  tools: ToolDefLike[];
}

export interface StepInput {
  ctx: AgentCtx;
  messages: unknown;
  facts: PromptFacts;
}

export type StepError = "bad_request" | "too_long" | "no_access" | "ai_down" | "busy" | "refusal" | "cut_off";
export type StepOut =
  | { ok: true; assistant: Block[]; toolResults: ToolResultBlock[]; done: boolean }
  | { ok: false; status: number; error: StepError };

export async function grizzStep(input: StepInput, deps: StepDeps): Promise<StepOut> {
  const { ctx, facts } = input;
  const tools = grizzTools(deps.tools, ctx.scopes);
  if (!tools.length) return { ok: false, status: 403, error: "no_access" };
  const clean = cleanMessages(input.messages);
  if (!clean.ok) return { ok: false, status: clean.error === "too_long" ? 413 : 400, error: clean.error };

  const res = await deps.callClaude({
    model: GRIZZ_MODEL,
    max_tokens: GRIZZ_MAX_TOKENS,
    output_config: { effort: GRIZZ_EFFORT },
    // Tools + system are the same on every step and every question that day:
    // the marker on the system block caches both (tools render first). The
    // top-level marker caches the growing transcript between steps.
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: systemPrompt(facts), cache_control: { type: "ephemeral" } }],
    tools,
    messages: clean.messages,
  }, { orgId: ctx.orgId, userId: ctx.userId, callType: "grizz" });

  if (res.status === 429 || res.status === 529) return { ok: false, status: 503, error: "busy" };
  const content = res.data?.content;
  if (res.status !== 200 || !Array.isArray(content)) {
    console.error("[grizz] model call failed:", res.status, JSON.stringify(res.data?.error ?? "").slice(0, 300));
    return { ok: false, status: 502, error: "ai_down" };
  }
  const stop = res.data.stop_reason;
  // A declined answer can arrive half-written: never show it as an answer.
  if (stop === "refusal") return { ok: false, status: 200, error: "refusal" };
  const assistant = content as Block[];
  const uses = toolUses(assistant);
  if (stop !== "tool_use") {
    // Cut off mid tool call (or nothing at all): the turn can't be kept, a
    // tool call without its result would break the next request.
    if (uses.length || !assistant.length) return { ok: false, status: 200, error: "cut_off" };
    return { ok: true, assistant, toolResults: [], done: true };
  }
  if (!uses.length) return { ok: false, status: 200, error: "cut_off" };

  const offered = new Set(tools.map((t) => t.name));
  const toolResults = await Promise.all(uses.map(async (u): Promise<ToolResultBlock> => {
    // Read-only, and only what this role was offered. Checked here as well as
    // in runTool's scope check: the model's word is never the permission.
    if (!isGrizzTool(u.name) || !offered.has(u.name)) {
      return toolResultBlock(u.id, { ok: false, error: "That isn't something you can do from here. Tell them where in the app it is done." });
    }
    try {
      return toolResultBlock(u.id, await deps.runTool(ctx, u.name, u.input, "grizz"));
    } catch {
      return toolResultBlock(u.id, { ok: false, error: "The lookup failed. Say so, and offer to try again." });
    }
  }));
  return { ok: true, assistant, toolResults, done: false };
}
