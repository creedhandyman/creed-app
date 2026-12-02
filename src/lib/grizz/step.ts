/**
 * Ask Grizz — the two server steps. Nothing is stored: the phone holds the
 * transcript and sends it back each time.
 *
 * grizzStep: ONE model call, then the LOOKUPS it asked for. The phone calls
 * /api/grizz in a loop (it shows "Checking the schedule…" between steps)
 * until `done`. An ACTION the model asks for is never run here: it comes back
 * in `pending` (with the job it names, read from the database) and the phone
 * shows a confirm card.
 *
 * grizzAct: no model call. Runs the actions of the transcript's last turn
 * that the person approved; the rest are answered "declined".
 *
 * Both go through the agent API's `runTool` (scope → rate limit → tool →
 * activity log), so Grizz in the app and an outside assistant share one set
 * of tools and rules. A tool in neither Grizz list is answered with an error
 * and never run.
 *
 * The model caller, tool runner and job reader are passed in, so the rules
 * here are tested with fakes (grizz.test.ts).
 */
import type { AgentCtx, ToolResult } from "../agent/server";
import type { AiUsageLog } from "../ai-usage";
import {
  GRIZZ_EFFORT, GRIZZ_MAX_TOKENS, GRIZZ_MODEL, actionBlocked, actionNeedsJob, blockedBlock, cleanMessages, declinedBlock, grizzTools, isGrizzAction, isGrizzTool,
  systemPrompt, toolResultBlock, toolUses,
  type Block, type JobLabel, type PendingAction, type PromptFacts, type ToolDefLike, type ToolResultBlock,
} from "./turn";

export interface StepDeps {
  callClaude: (body: Record<string, unknown>, log: AiUsageLog) => Promise<{ status: number; data: Record<string, unknown> }>;
  runTool: (ctx: AgentCtx, name: string, args: unknown, via: "grizz") => Promise<ToolResult>;
  /** Who and where, for the job ids an action names (this business only). */
  jobLabels: (ctx: AgentCtx, ids: string[]) => Promise<Record<string, JobLabel>>;
  tools: ToolDefLike[];
}

export interface StepInput {
  ctx: AgentCtx;
  messages: unknown;
  facts: PromptFacts;
}

export type StepError = "bad_request" | "too_long" | "no_access" | "ai_down" | "busy" | "refusal" | "cut_off";
export type StepOut =
  | { ok: true; assistant: Block[]; toolResults: ToolResultBlock[]; pending: PendingAction[]; done: boolean }
  | { ok: false; status: number; error: StepError };

const NO_JOB = "No job with that id in this business. Look the job up again.";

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
    return { ok: true, assistant, toolResults: [], pending: [], done: true };
  }
  if (!uses.length) return { ok: false, status: 200, error: "cut_off" };

  const offered = new Set(tools.map((t) => t.name));
  // Actions that may become a card: allowed, offered to this role, and about
  // a job that really is this business's.
  const wanted = uses.filter((u) => isGrizzAction(u.name) && offered.has(u.name) && !actionBlocked(u.name, u.input));
  let labels: Record<string, JobLabel> = {};
  const jobIds = [...new Set(wanted.filter((u) => actionNeedsJob(u.name)).map((u) => String((u.input as { job_id: string }).job_id).trim()))];
  if (jobIds.length) {
    try { labels = await deps.jobLabels(ctx, jobIds); } catch { labels = {}; }
  }
  const pending: PendingAction[] = [];
  const settled = await Promise.all(uses.map(async (u): Promise<ToolResultBlock | null> => {
    if (isGrizzAction(u.name)) {
      // NEVER run here. The model's word is not the permission: the person's
      // tap on the card is (grizzAct).
      if (!offered.has(u.name)) return blockedBlock(u.id, "That isn't something you can do from here. Tell them where in the app it is done.");
      const why = actionBlocked(u.name, u.input);
      if (why) return blockedBlock(u.id, why);
      const inputObj = u.input as Record<string, unknown>;
      const job = actionNeedsJob(u.name) ? labels[String(inputObj.job_id).trim()] : null;
      if (actionNeedsJob(u.name) && !job) return blockedBlock(u.id, NO_JOB);
      pending.push({ id: u.id, name: u.name, input: inputObj, job: job || null });
      return null;
    }
    // Lookups: only what this role was offered. Checked here as well as in
    // runTool's scope check.
    if (!isGrizzTool(u.name) || !offered.has(u.name)) {
      return toolResultBlock(u.id, { ok: false, error: "That isn't something you can do from here. Tell them where in the app it is done." });
    }
    try {
      return toolResultBlock(u.id, await deps.runTool(ctx, u.name, u.input, "grizz"));
    } catch {
      return toolResultBlock(u.id, { ok: false, error: "The lookup failed. Say so, and offer to try again." });
    }
  }));
  return { ok: true, assistant, toolResults: settled.filter((r): r is ToolResultBlock => !!r), pending, done: false };
}

export type ActOut =
  | { ok: true; toolResults: ToolResultBlock[] }
  | { ok: false; status: number; error: "bad_request" | "no_access" };

/**
 * Run the approved actions of the transcript's LAST turn (which must be
 * Grizz's, still unanswered). What runs is exactly the tool call in that
 * turn, the same one the card was drawn from. Actions not in `approved` are
 * answered "declined". One at a time, in the order asked: two actions on the
 * same job must not race.
 */
export async function grizzAct(input: { ctx: AgentCtx; messages: unknown; approved: unknown }, deps: Pick<StepDeps, "runTool" | "tools">): Promise<ActOut> {
  const { ctx } = input;
  const offered = new Set(grizzTools(deps.tools, ctx.scopes).map((t) => t.name));
  if (!offered.size) return { ok: false, status: 403, error: "no_access" };
  const last = Array.isArray(input.messages) ? input.messages[input.messages.length - 1] as { role?: unknown; content?: unknown } | undefined : undefined;
  if (!last || last.role !== "assistant" || !Array.isArray(last.content)) return { ok: false, status: 400, error: "bad_request" };
  const actions = toolUses(last.content as Block[]).filter((u) => isGrizzAction(u.name));
  if (!actions.length) return { ok: false, status: 400, error: "bad_request" };
  const yes = new Set(Array.isArray(input.approved) ? input.approved.filter((x): x is string => typeof x === "string") : []);

  const toolResults: ToolResultBlock[] = [];
  for (const u of actions) {
    if (!offered.has(u.name)) { toolResults.push(blockedBlock(u.id, "That isn't something you can do from here.")); continue; }
    const why = actionBlocked(u.name, u.input);
    if (why) { toolResults.push(blockedBlock(u.id, why)); continue; }
    if (!yes.has(u.id)) { toolResults.push(declinedBlock(u.id)); continue; }
    try {
      toolResults.push(toolResultBlock(u.id, await deps.runTool(ctx, u.name, u.input, "grizz")));
    } catch {
      toolResults.push(toolResultBlock(u.id, { ok: false, error: "It failed partway. Tell them to check the job before trying again." }));
    }
  }
  return { ok: true, toolResults };
}
