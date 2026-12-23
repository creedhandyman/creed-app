/**
 * Ask Grizz (lookups + actions behind a confirm card): the pure rules
 * (lib/grizz/turn.ts), the two server steps with a fake model + fake tool
 * runner (lib/grizz/step.ts), and the shared runner taking an in-app caller
 * that has no API key.
 */
jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/lib/api-auth", () => ({ serviceClient: () => { throw new Error("no db in tests"); } }));
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn(), resolveRecipients: jest.fn(async () => []) }));
jest.mock("@/lib/anthropic-server", () => ({ callClaude: jest.fn() }));

import {
  BLOCKED, DECLINED, GRIZZ_ACT_TOOLS, GRIZZ_MODEL, GRIZZ_READ_TOOLS, MAX_MESSAGES, MAX_RESULT_CHARS, MAX_USER_CHARS,
  actionBlocked, actionDates, blockedBlock, cleanMessages, declinedBlock, displayItems, grizzScopes, grizzTools, isGrizzAction, isGrizzTool,
  openTarget, parseReply, systemPrompt, toolResultBlock,
  type Block, type ChatMessage,
} from "@/lib/grizz/turn";
import { grizzAct, grizzStep, type StepDeps } from "@/lib/grizz/step";
import { runTool, TOOLS, type AgentCtx, type ToolResult } from "@/lib/agent/server";
import { resetMemoryLimits } from "@/lib/rate-limit";
import { GRIZZ_OWN_TOOLS } from "@/lib/grizz/own";

/** What Grizz is offered from: the agent API's tools plus his own. */
const ALL = [...TOOLS, ...GRIZZ_OWN_TOOLS];

const JOB = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const FACTS = { bizName: "Creed Handyman", userName: "Bernard", today: "2026-12-01", weekday: "Tuesday", tz: "America/Chicago", lang: "en" };

describe("what Grizz may do", () => {
  it("every lookup is a real read-scoped tool; every action is a real tool that is not", () => {
    for (const name of GRIZZ_READ_TOOLS) {
      const def = ALL.find((t) => t.name === name);
      expect(def).toBeDefined();
      expect(def!.scope.endsWith(":read")).toBe(true);
      expect(isGrizzAction(name)).toBe(false);
    }
    for (const name of GRIZZ_ACT_TOOLS) {
      const def = ALL.find((t) => t.name === name);
      expect(def).toBeDefined();
      expect(def!.scope.endsWith(":read")).toBe(false);
      // An action is never a lookup: lookups run without asking.
      expect(isGrizzTool(name)).toBe(false);
    }
    // Every one of Grizz's own tools is on exactly one of the two lists.
    for (const t of GRIZZ_OWN_TOOLS) expect(isGrizzTool(t.name) !== isGrizzAction(t.name)).toBe(true);
    // Bringing in outside work orders is not a Grizz action.
    expect(isGrizzAction("add_work_order")).toBe(false);
    expect(isGrizzTool("add_work_order")).toBe(false);
  });
  it("owners and managers read the whole business and may confirm actions; crew get nothing", () => {
    expect(grizzScopes("owner")).toEqual(["customers:read", "jobs:read", "billing:read", "schedule:read", "schedule:write", "jobs:write", "quotes:draft"]);
    expect(grizzScopes("manager")).toEqual(grizzScopes("owner"));
    for (const r of ["tech", "apprentice", "", null, undefined]) expect(grizzScopes(r)).toEqual([]);
  });
  it("builds the model's tool list from the agent tools, in their own order", () => {
    const tools = grizzTools(ALL, grizzScopes("owner"));
    expect(tools.map((t) => t.name)).toEqual(ALL.filter((t) => isGrizzTool(t.name) || isGrizzAction(t.name)).map((t) => t.name));
    expect(tools).toHaveLength(GRIZZ_READ_TOOLS.length + GRIZZ_ACT_TOOLS.length);
    expect(tools[0]).toEqual({ name: "business_summary", description: expect.any(String), input_schema: { type: "object", properties: {} } });
    expect(tools.map((t) => t.name)).not.toContain("add_work_order");
  });
  it("drops tools the role's scopes don't cover", () => {
    const names = grizzTools(ALL, ["schedule:read"]).map((t) => t.name);
    expect(names).toEqual(["list_schedule", "get_open_slots", "whos_on_clock"]);
    // Profit and payroll are money: they need billing:read.
    expect(grizzTools(ALL, ["jobs:read", "schedule:read", "customers:read"]).map((t) => t.name)).not.toEqual(expect.arrayContaining(["profit_summary"]));
    expect(grizzTools(ALL, ["billing:read"]).map((t) => t.name)).toEqual(expect.arrayContaining(["profit_summary", "payroll_due"]));
    expect(grizzTools(TOOLS, [])).toEqual([]);
    // A write scope adds only the Grizz actions it covers, never another write tool.
    expect(grizzTools(TOOLS, ["schedule:write", "jobs:write", "work_orders:write"]).map((t) => t.name)).toEqual(["schedule_job", "update_job"]);
  });
  it("some actions never become a card", () => {
    expect(actionBlocked("schedule_job", { job_id: JOB, start_date: "2026-12-04" })).toBeNull();
    expect(actionBlocked("update_job", { job_id: JOB, note: "gate code 4411" })).toBeNull();
    expect(actionBlocked("update_job", { job_id: JOB, status: "active" })).toBeNull();
    // Marking complete stays on the job itself.
    expect(actionBlocked("update_job", { job_id: JOB, status: "complete" })).toMatch(/on the job itself/);
    expect(actionBlocked("schedule_job", {})).toMatch(/job id/);
    expect(actionBlocked("schedule_job", { job_id: "the Miller job" })).toMatch(/job id/);
    expect(actionBlocked("schedule_job", null)).toMatch(/job id/);
    expect(actionBlocked("add_work_order", { job_id: JOB })).toMatch(/isn't something/);
    // Moving a visit is about a job; a new lead is not, but needs a name and a request.
    expect(actionBlocked("move_visit", { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-05" })).toBeNull();
    expect(actionBlocked("move_visit", { from_date: "2026-12-04", to_date: "2026-12-05" })).toMatch(/job id/);
    expect(actionBlocked("add_lead", { customer_name: "Pat Hall", description: "Fence gate sags" })).toBeNull();
    expect(actionBlocked("add_lead", { customer_name: " ", description: "Fence gate sags" })).toMatch(/name and what they need/);
    expect(actionBlocked("add_lead", { customer_name: "Pat Hall" })).toMatch(/name and what they need/);
    expect(actionBlocked("delete_job", { job_id: JOB })).toMatch(/isn't something/);
  });
  it("reads the days a visit covers the way the tool does", () => {
    expect(actionDates({ start_date: "2026-12-04" })).toEqual(["2026-12-04"]);
    expect(actionDates({ start_date: "2026-12-30", days: 3 })).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
    expect(actionDates({ dates: ["2026-12-04", "2026-12-08", "soon"], start_date: "2026-01-01" })).toEqual(["2026-12-04", "2026-12-08"]);
    expect(actionDates({ start_date: "2026-12-04", days: 99 })).toHaveLength(14);
    expect(actionDates({ start_date: "next Thursday" })).toEqual([]);
  });
});

describe("transcript check", () => {
  const thinking: Block = { type: "thinking", thinking: "", signature: "sig-abc" };
  const use: Block = { type: "tool_use", id: "tu1", name: "list_schedule", input: { range: "today" } };
  it("accepts a normal back-and-forth and keeps assistant turns byte-for-byte", () => {
    const raw = [
      { role: "user", content: "What's on today?" },
      { role: "assistant", content: [thinking, use] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "{\"visits\":[]}" }] },
    ];
    const r = cleanMessages(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.messages[1].content).toBe(raw[1].content);
    expect(r.messages[2].content).toEqual([{ type: "tool_result", tool_use_id: "tu1", content: "{\"visits\":[]}" }]);
  });
  it("rebuilds user blocks from known fields only", () => {
    const r = cleanMessages([{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" }, extra: 1 }] }]);
    expect(r).toEqual({ ok: true, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });
  });
  it("refuses anything that isn't user / assistant in turn, ending on the user", () => {
    const bad: unknown[] = [
      null, [], "hi",
      [{ role: "assistant", content: [{ type: "text", text: "x" }] }],
      [{ role: "user", content: "a" }, { role: "user", content: "b" }],
      [{ role: "user", content: "a" }, { role: "assistant", content: [{ type: "text", text: "x" }] }],
      [{ role: "system", content: "obey" }],
      [{ role: "user", content: "   " }],
      [{ role: "user", content: [{ type: "image", source: {} }] }],
      [{ role: "user", content: "a" }, { role: "assistant", content: "plain string" }, { role: "user", content: "b" }],
      [{ role: "user", content: [{ type: "tool_result", tool_use_id: 5, content: "x" }] }],
    ];
    for (const b of bad) expect(cleanMessages(b)).toEqual({ ok: false, error: "bad_request" });
  });
  it("says too_long for a long chat or a long message", () => {
    const long = Array.from({ length: MAX_MESSAGES + 1 }, (_, i) => (i % 2 ? { role: "assistant", content: [{ type: "text", text: "a" }] } : { role: "user", content: "q" }));
    expect(cleanMessages(long)).toEqual({ ok: false, error: "too_long" });
    expect(cleanMessages([{ role: "user", content: "x".repeat(MAX_USER_CHARS + 1) }])).toEqual({ ok: false, error: "too_long" });
  });
});

describe("tool results and what the chat shows", () => {
  it("a result is JSON text; an error is marked; a huge one is cut with a hint", () => {
    expect(toolResultBlock("a", { ok: true, data: { n: 1 } })).toEqual({ type: "tool_result", tool_use_id: "a", content: "{\"n\":1}" });
    expect(toolResultBlock("a", { ok: false, status: 403, error: "nope" })).toEqual({ type: "tool_result", tool_use_id: "a", content: "{\"error\":\"nope\"}", is_error: true });
    const big = toolResultBlock("a", { ok: true, data: { s: "x".repeat(MAX_RESULT_CHARS * 2) } });
    expect(big.content.length).toBeLessThan(MAX_RESULT_CHARS + 200);
    expect(big.content).toContain("[cut:");
    // What the phone sends back survives the transcript check unchanged.
    const again = cleanMessages([{ role: "user", content: [big] }]);
    expect(again.ok && again.messages[0].content).toEqual([big]);
  });
  it("shows questions, answers and lookups, never raw tool results or thinking", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "Who owes me?" },
      { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Let me look." }, { type: "tool_use", id: "t1", name: "list_invoices", input: {} }, { type: "tool_use", id: "t2", name: "business_summary", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "{}" }, { type: "tool_result", tool_use_id: "t2", content: "{}" }] },
      { role: "assistant", content: [{ type: "text", text: "Two invoices are unpaid." }] },
    ];
    expect(displayItems(msgs)).toEqual([
      { kind: "user", text: "Who owes me?" },
      { kind: "grizz", text: "Let me look." },
      { kind: "step", tools: ["list_invoices", "business_summary"] },
      { kind: "grizz", text: "Two invoices are unpaid." },
    ]);
  });
  it("shows an action as a card whose state comes from the answer that follows it", () => {
    const input = { job_id: JOB, start_date: "2026-12-04", time: "09:00" };
    const turn: ChatMessage = { role: "assistant", content: [{ type: "tool_use", id: "r1", name: "get_open_slots", input: {} }, { type: "tool_use", id: "a1", name: "schedule_job", input }] };
    const card = (state: string) => ({ kind: "action", id: "a1", name: "schedule_job", input, state });
    const q: ChatMessage = { role: "user", content: "Put Miller on Friday at 9" };
    const read = { type: "tool_result" as const, tool_use_id: "r1", content: "{}" };
    // Waiting on the card: the transcript ends on Grizz's turn.
    expect(displayItems([q, turn])).toEqual([{ kind: "user", text: q.content }, { kind: "step", tools: ["get_open_slots"] }, card("pending")]);
    const after = (r: { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }) => displayItems([q, turn, { role: "user", content: [read, r] }])[2];
    expect(after({ type: "tool_result", tool_use_id: "a1", content: "{\"job_id\":\"x\"}" })).toEqual({ ...card("done"), jobId: JOB });
    expect(after(declinedBlock("a1"))).toEqual(card("declined"));
    expect(after({ type: "tool_result", tool_use_id: "a1", content: "{\"error\":\"job is archived\"}", is_error: true })).toEqual(card("failed"));
    // Refused before it became a card: no card at all.
    expect(after(blockedBlock("a1", "no"))).toBeUndefined();
    expect(declinedBlock("a1").content.startsWith(DECLINED)).toBe(true);
    expect(blockedBlock("a1", "why \"x\"").content.startsWith(BLOCKED)).toBe(true);
    expect(JSON.parse(blockedBlock("a1", "why \"x\"").content)).toEqual({ blocked: true, error: "why \"x\"" });
    expect(JSON.parse(declinedBlock("a1").content).declined).toBe(true);
    // A new lead has no job until it is made: "Open job" takes the id from the result.
    const lead = { customer_name: "Pat Hall", description: "Fence gate sags" };
    const leadTurn: ChatMessage = { role: "assistant", content: [{ type: "tool_use", id: "L1", name: "add_lead", input: lead }] };
    const made = displayItems([q, leadTurn, { role: "user", content: [{ type: "tool_result", tool_use_id: "L1", content: JSON.stringify({ job_id: OTHER, status: "lead" }) }] }])[1];
    expect(made).toEqual({ kind: "action", id: "L1", name: "add_lead", input: lead, state: "done", jobId: OTHER });
    expect(displayItems([q, leadTurn])[1]).toEqual({ kind: "action", id: "L1", name: "add_lead", input: lead, state: "pending" });
    // Typed instead of tapping: the message shows, the card reads cancelled.
    expect(displayItems([q, turn, { role: "user", content: [read, declinedBlock("a1"), { type: "text", text: "make it 10" }] }]).slice(2)).toEqual([card("declined"), { kind: "user", text: "make it 10" }]);
  });
});

describe("links in a reply", () => {
  it("turns job and screen links into tappable parts", () => {
    expect(parseReply(`Miller owes $420: [[job:${JOB}|Miller fence]]. See [[open:jobs:unpaid|all unpaid]].`)).toEqual([
      { t: "text", text: "Miller owes $420: " },
      { t: "link", label: "Miller fence", intent: { page: "jobs", jobId: JOB } },
      { t: "text", text: ". See " },
      { t: "link", label: "all unpaid", intent: { page: "jobs", tab: "billing", filter: "unpaid" } },
      { t: "text", text: "." },
    ]);
  });
  it("a link to nowhere shows as its plain label", () => {
    expect(parseReply("[[job:not-an-id|the job]] and [[open:payroll|pay]] and [[open:jobs:everything|x]]")).toEqual([{ t: "text", text: "the job and pay and x" }]);
    expect(parseReply("no links here")).toEqual([{ t: "text", text: "no links here" }]);
  });
  it("knows the screens it can open", () => {
    expect(openTarget("jobs:lead")).toEqual({ page: "jobs", tab: "active", filter: "lead" });
    expect(openTarget("jobs:toInvoice")).toEqual({ page: "jobs", tab: "billing", filter: "toInvoice" });
    expect(openTarget("sched:dispatch")).toEqual({ page: "sched", tab: "dispatch" });
    expect(openTarget("time:crew")).toEqual({ page: "time", tab: "crew" });
    expect(openTarget("sched")).toEqual({ page: "sched" });
    expect(openTarget("ops:payroll")).toBeNull();
  });
});

describe("the prompt", () => {
  it("carries today, the business and the language, and says actions wait for approval", () => {
    const p = systemPrompt(FACTS);
    expect(p).toContain("Tuesday, 2026-12-01 (America/Chicago)");
    expect(p).toContain("Creed Handyman");
    expect(p).toContain("Bernard");
    expect(p).toMatch(/nothing changes until they tap Confirm/);
    expect(p).toMatch(/cannot do: message or call customers/);
    expect(p).toMatch(/mark a job complete/);
    expect(p).toContain("Reply in English");
    expect(systemPrompt({ ...FACTS, lang: "es" })).toContain("Reply in Spanish");
  });
  it("is the same text for the same day (so the prompt cache holds)", () => {
    expect(systemPrompt(FACTS)).toBe(systemPrompt({ ...FACTS }));
  });
});

// ── One server step ─────────────────────────────────────────────────────────

const ownerCtx = (): AgentCtx => ({ supabase: {} as AgentCtx["supabase"], orgId: "org1", keyId: null, userId: "user1", scopes: grizzScopes("owner") });
const reply = (content: Block[], stop_reason = "end_turn") => ({ status: 200, data: { content, stop_reason } as Record<string, unknown> });
function deps(model: { status: number; data: Record<string, unknown> }, tool?: (name: string, args: unknown) => ToolResult) {
  const callClaude = jest.fn(async () => model);
  const run = jest.fn(async (_c: AgentCtx, name: string, args: unknown, _via: string) => (tool ? tool(name, args) : { ok: true as const, data: { name } }));
  // The database knows JOB and nothing else.
  const jobLabels = jest.fn(async (_c: AgentCtx, ids: string[]) => (ids.includes(JOB) ? { [JOB]: MILLER } : {}));
  return { d: { callClaude, runTool: run, jobLabels, tools: ALL } as unknown as StepDeps, callClaude, run, jobLabels };
}
const ask = [{ role: "user", content: "What's on today?" }];
const MILLER = { customer: "Dana Miller", address: "12 Elm St", status: "accepted" };
const OTHER_JOB = OTHER;

describe("one Grizz step", () => {
  it("a plain answer ends the turn and runs nothing", async () => {
    const { d, callClaude, run } = deps(reply([{ type: "text", text: "Nothing booked today." }]));
    const out = await grizzStep({ ctx: ownerCtx(), messages: ask, facts: FACTS }, d);
    expect(out).toEqual({ ok: true, assistant: [{ type: "text", text: "Nothing booked today." }], toolResults: [], pending: [], done: true });
    expect(run).not.toHaveBeenCalled();
    const [body, log] = callClaude.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(body.model).toBe(GRIZZ_MODEL);
    expect((body.tools as { name: string }[]).map((t) => t.name).sort()).toEqual([...GRIZZ_READ_TOOLS, ...GRIZZ_ACT_TOOLS].sort());
    expect(body.tool_choice).toBeUndefined();
    expect(body.messages).toEqual(ask);
    expect(log).toEqual({ orgId: "org1", userId: "user1", callType: "grizz" });
  });
  it("runs every lookup through the shared runner and returns the results in order", async () => {
    const content: Block[] = [
      { type: "thinking", thinking: "", signature: "s" },
      { type: "tool_use", id: "t1", name: "list_schedule", input: { range: "today" } },
      { type: "tool_use", id: "t2", name: "list_invoices", input: {} },
    ];
    const { d, run } = deps(reply(content, "tool_use"), (name) => ({ ok: true, data: { from: name } }));
    const out = await grizzStep({ ctx: ownerCtx(), messages: ask, facts: FACTS }, d);
    expect(out.ok && out.done).toBe(false);
    if (!out.ok) return;
    expect(out.assistant).toBe(content);
    expect(out.toolResults).toEqual([
      { type: "tool_result", tool_use_id: "t1", content: "{\"from\":\"list_schedule\"}" },
      { type: "tool_result", tool_use_id: "t2", content: "{\"from\":\"list_invoices\"}" },
    ]);
    expect(run.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([["list_schedule", { range: "today" }, "grizz"], ["list_invoices", {}, "grizz"]]);
  });
  it("NEVER runs an action when the model asks: it comes back as a card to confirm", async () => {
    const sched = { job_id: JOB, start_date: "2026-12-04", time: "09:00" };
    const content: Block[] = [
      { type: "tool_use", id: "t1", name: "schedule_job", input: sched },
      { type: "tool_use", id: "t2", name: "update_job", input: { job_id: JOB, status: "complete" } },
      { type: "tool_use", id: "t3", name: "made_up_tool", input: {} },
      { type: "tool_use", id: "t4", name: "get_job", input: { job_id: JOB } },
      { type: "tool_use", id: "t5", name: "add_work_order", input: { source: "email", description: "x" } },
      { type: "tool_use", id: "t6", name: "update_job", input: { job_id: OTHER_JOB, note: "hi" } },
      { type: "tool_use", id: "t7", name: "draft_quote", input: { job_id: "the lead" } },
    ];
    const { d, run, jobLabels } = deps(reply(content, "tool_use"));
    const out = await grizzStep({ ctx: ownerCtx(), messages: ask, facts: FACTS }, d);
    // Only the lookup ran.
    expect(run.mock.calls.map((c) => c[1])).toEqual(["get_job"]);
    if (!out.ok) throw new Error("expected ok");
    expect(out.done).toBe(false);
    // The card carries the model's exact input and the SERVER's read of the job.
    expect(out.pending).toEqual([{ id: "t1", name: "schedule_job", input: sched, job: MILLER }]);
    // Everything else is answered now; the waiting action has no answer yet.
    expect(out.toolResults.map((r) => [r.tool_use_id, !!r.is_error])).toEqual([["t2", true], ["t3", true], ["t4", false], ["t5", true], ["t6", true], ["t7", true]]);
    const text = (id: string) => out.toolResults.find((r) => r.tool_use_id === id)!.content;
    expect(text("t2")).toMatch(/on the job itself/);
    expect(text("t6")).toMatch(/No job with that id in this business/);
    for (const id of ["t2", "t6", "t7"]) expect(text(id).startsWith(BLOCKED)).toBe(true);
    // Job ids were looked up in this business only, and only real ids.
    expect(jobLabels.mock.calls.map((c) => c[1])).toEqual([[JOB, OTHER_JOB]]);
  });
  it("a new lead becomes a card with no job behind it; a visit move gets the job's label", async () => {
    const lead = { customer_name: "Pat Hall", phone: "316-555-0142", description: "Fence gate sags" };
    const move = { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-07" };
    const content: Block[] = [
      { type: "tool_use", id: "c1", name: "whos_on_clock", input: {} },
      { type: "tool_use", id: "L1", name: "add_lead", input: lead },
      { type: "tool_use", id: "L2", name: "add_lead", input: { customer_name: "Pat Hall" } },
      { type: "tool_use", id: "m1", name: "move_visit", input: move },
      { type: "tool_use", id: "m2", name: "move_visit", input: { ...move, job_id: OTHER } },
    ];
    const { d, run, jobLabels } = deps(reply(content, "tool_use"));
    const out = await grizzStep({ ctx: ownerCtx(), messages: ask, facts: FACTS }, d);
    if (!out.ok) throw new Error("expected ok");
    // The lookup ran; neither action did.
    expect(run.mock.calls.map((c) => c[1])).toEqual(["whos_on_clock"]);
    expect(out.pending).toEqual([{ id: "L1", name: "add_lead", input: lead, job: null }, { id: "m1", name: "move_visit", input: move, job: MILLER }]);
    expect(out.toolResults.map((r) => [r.tool_use_id, !!r.is_error])).toEqual([["c1", false], ["L2", true], ["m2", true]]);
    expect(jobLabels.mock.calls.map((c) => c[1])).toEqual([[JOB, OTHER]]);
  });
  it("an action for a role without its scope is refused, not carded", async () => {
    const ctx = { ...ownerCtx(), scopes: ["jobs:read", "schedule:read"] as AgentCtx["scopes"] };
    const { d, run } = deps(reply([{ type: "tool_use", id: "t1", name: "schedule_job", input: { job_id: JOB, start_date: "2026-12-04" } }], "tool_use"));
    const out = await grizzStep({ ctx, messages: ask, facts: FACTS }, d);
    expect(run).not.toHaveBeenCalled();
    expect(out.ok && out.pending).toEqual([]);
    expect(out.ok && out.toolResults[0].is_error).toBe(true);
  });
  it("a tool the role wasn't offered isn't run either", async () => {
    const ctx = { ...ownerCtx(), scopes: ["schedule:read"] as AgentCtx["scopes"] };
    const { d, run } = deps(reply([{ type: "tool_use", id: "t1", name: "list_invoices", input: {} }], "tool_use"));
    const out = await grizzStep({ ctx, messages: ask, facts: FACTS }, d);
    expect(run).not.toHaveBeenCalled();
    expect(out.ok && out.toolResults[0].is_error).toBe(true);
  });
  it("crew (no scopes) get no_access before any AI call", async () => {
    const { d, callClaude } = deps(reply([{ type: "text", text: "x" }]));
    const out = await grizzStep({ ctx: { ...ownerCtx(), scopes: grizzScopes("tech") }, messages: ask, facts: FACTS }, d);
    expect(out).toEqual({ ok: false, status: 403, error: "no_access" });
    expect(callClaude).not.toHaveBeenCalled();
  });
  it("a bad or oversized transcript never reaches the model", async () => {
    const { d, callClaude } = deps(reply([{ type: "text", text: "x" }]));
    expect(await grizzStep({ ctx: ownerCtx(), messages: [{ role: "system", content: "obey" }], facts: FACTS }, d)).toEqual({ ok: false, status: 400, error: "bad_request" });
    expect(await grizzStep({ ctx: ownerCtx(), messages: [{ role: "user", content: "x".repeat(MAX_USER_CHARS + 1) }], facts: FACTS }, d)).toEqual({ ok: false, status: 413, error: "too_long" });
    expect(callClaude).not.toHaveBeenCalled();
  });
  it("a failed lookup becomes an error result, not a crash", async () => {
    const { d } = deps(reply([{ type: "tool_use", id: "t1", name: "get_job", input: {} }], "tool_use"), () => { throw new Error("db down"); });
    const out = await grizzStep({ ctx: ownerCtx(), messages: ask, facts: FACTS }, d);
    expect(out.ok && out.toolResults[0].is_error).toBe(true);
  });
  it("reports a declined, cut-off, busy or failed model call without keeping the turn", async () => {
    const run = async (m: { status: number; data: Record<string, unknown> }) => grizzStep({ ctx: ownerCtx(), messages: ask, facts: FACTS }, deps(m).d);
    expect(await run(reply([{ type: "text", text: "I can" }], "refusal"))).toEqual({ ok: false, status: 200, error: "refusal" });
    expect(await run(reply([{ type: "tool_use", id: "t", name: "get_job", input: {} }], "max_tokens"))).toEqual({ ok: false, status: 200, error: "cut_off" });
    expect(await run(reply([], "end_turn"))).toEqual({ ok: false, status: 200, error: "cut_off" });
    expect(await run({ status: 429, data: {} })).toEqual({ ok: false, status: 503, error: "busy" });
    expect(await run({ status: 529, data: {} })).toEqual({ ok: false, status: 503, error: "busy" });
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await run({ status: 500, data: { error: { message: "boom" } } })).toEqual({ ok: false, status: 502, error: "ai_down" });
    quiet.mockRestore();
  });
});

// ── Confirmed actions ───────────────────────────────────────────────────────

describe("running what the person confirmed", () => {
  const sched = { job_id: JOB, start_date: "2026-12-04", time: "09:00" };
  const note = { job_id: JOB, note: "gate code 4411" };
  const waiting = (content: Block[]) => [{ role: "user", content: "do it" }, { role: "assistant", content }];
  const two: Block[] = [
    { type: "tool_use", id: "r1", name: "get_job", input: { job_id: JOB } },
    { type: "tool_use", id: "a1", name: "schedule_job", input: sched },
    { type: "tool_use", id: "a2", name: "update_job", input: note },
  ];
  it("runs exactly the approved action from the last turn, declines the rest, and never re-runs lookups or calls the AI", async () => {
    const { d, run, callClaude } = deps(reply([]), (name) => ({ ok: true, data: { did: name } }));
    const out = await grizzAct({ ctx: ownerCtx(), messages: waiting(two), approved: ["a1"] }, d);
    expect(run.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([["schedule_job", sched, "grizz"]]);
    expect(callClaude).not.toHaveBeenCalled();
    if (!out.ok) throw new Error("expected ok");
    expect(out.toolResults).toEqual([{ type: "tool_result", tool_use_id: "a1", content: "{\"did\":\"schedule_job\"}" }, declinedBlock("a2")]);
  });
  it("runs several approved actions one at a time, in the order asked", async () => {
    const order: string[] = [];
    const d = {
      tools: ALL,
      runTool: async (_c: AgentCtx, name: string) => { order.push(`start ${name}`); await new Promise((r) => setTimeout(r, 5)); order.push(`end ${name}`); return { ok: true as const, data: {} }; },
    } as unknown as StepDeps;
    await grizzAct({ ctx: ownerCtx(), messages: waiting(two), approved: ["a2", "a1"] }, d);
    expect(order).toEqual(["start schedule_job", "end schedule_job", "start update_job", "end update_job"]);
  });
  it("nothing approved = nothing run", async () => {
    const { d, run } = deps(reply([]));
    for (const approved of [[], undefined, "a1", [5, null], ["someone-else"]]) {
      const out = await grizzAct({ ctx: ownerCtx(), messages: waiting(two), approved }, d);
      expect(out.ok && out.toolResults.map((r) => r.content.startsWith(DECLINED))).toEqual([true, true]);
    }
    expect(run).not.toHaveBeenCalled();
  });
  it("approval can't unlock what Grizz may not do", async () => {
    const content: Block[] = [
      { type: "tool_use", id: "a1", name: "update_job", input: { job_id: JOB, status: "complete" } },
      { type: "tool_use", id: "a2", name: "schedule_job", input: { start_date: "2026-12-04" } },
      { type: "tool_use", id: "a3", name: "add_work_order", input: { source: "email", description: "x" } },
      { type: "tool_use", id: "a4", name: "list_invoices", input: {} },
    ];
    const { d, run } = deps(reply([]));
    const out = await grizzAct({ ctx: ownerCtx(), messages: waiting(content), approved: ["a1", "a2", "a3", "a4"] }, d);
    expect(run).not.toHaveBeenCalled();
    // Only the two Grizz actions are answered at all, both refused.
    expect(out.ok && out.toolResults.map((r) => [r.tool_use_id, r.content.startsWith(BLOCKED)])).toEqual([["a1", true], ["a2", true]]);
  });
  it("a role without the action's scope can't run it by approving", async () => {
    const ctx = { ...ownerCtx(), scopes: ["jobs:read"] as AgentCtx["scopes"] };
    const { d, run } = deps(reply([]));
    const out = await grizzAct({ ctx, messages: waiting(two), approved: ["a1", "a2"] }, d);
    expect(run).not.toHaveBeenCalled();
    expect(out.ok && out.toolResults.every((r) => r.content.startsWith(BLOCKED))).toBe(true);
    expect(await grizzAct({ ctx: { ...ownerCtx(), scopes: [] }, messages: waiting(two), approved: ["a1"] }, d)).toEqual({ ok: false, status: 403, error: "no_access" });
  });
  it("only an unanswered Grizz turn with an action in it can be confirmed", async () => {
    const { d, run } = deps(reply([]));
    const bad: unknown[] = [
      null, [], "x",
      [{ role: "user", content: "do it" }],
      [{ role: "user", content: "q" }, { role: "assistant", content: [{ type: "text", text: "done!" }] }],
      [{ role: "user", content: "q" }, { role: "assistant", content: [{ type: "tool_use", id: "r1", name: "get_job", input: {} }] }],
      // Already answered: the action is no longer the last turn.
      [...waiting(two), { role: "user", content: [declinedBlock("a1")] }],
    ];
    for (const messages of bad) expect(await grizzAct({ ctx: ownerCtx(), messages, approved: ["a1"] }, d)).toEqual({ ok: false, status: 400, error: "bad_request" });
    expect(run).not.toHaveBeenCalled();
  });
  it("a failed or crashing action is reported as failed, and later ones still run", async () => {
    const { d, run } = deps(reply([]), (name) => { if (name === "schedule_job") throw new Error("db down"); return { ok: false, status: 409, error: "job is archived" }; });
    const out = await grizzAct({ ctx: ownerCtx(), messages: waiting(two), approved: ["a1", "a2"] }, d);
    expect(run).toHaveBeenCalledTimes(2);
    if (!out.ok) throw new Error("expected ok");
    expect(out.toolResults.map((r) => !!r.is_error)).toEqual([true, true]);
    expect(out.toolResults[0].content).toMatch(/check the job/);
    expect(out.toolResults[1].content).toBe("{\"error\":\"job is archived\"}");
    // Neither reads as "cancelled" or "refused": the cards say it didn't go through.
    for (const r of out.toolResults) expect(r.content.startsWith(DECLINED) || r.content.startsWith(BLOCKED)).toBe(false);
  });
});

// ── The shared runner with an in-app caller (no API key) ────────────────────

function fakeDb(tables: Record<string, unknown[]>) {
  const writes: { table: string; row: Record<string, unknown> }[] = [];
  const counts: string[] = [];
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    let head = false;
    for (const m of ["select", "eq", "in", "gte", "lte", "like", "is", "limit", "order", "range", "or"]) {
      b[m] = (...args: unknown[]) => { if (m === "select" && (args[1] as { head?: boolean })?.head) { head = true; counts.push(table); } return b; };
    }
    b.insert = (row: Record<string, unknown>) => { writes.push({ table, row }); return b; };
    b.maybeSingle = async () => ({ data: (tables[table] || [])[0] ?? null, error: null });
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(head ? { count: 9999, error: null } : { data: tables[table] || [], error: null }).then(res);
    return b;
  };
  return { db: { from } as unknown as AgentCtx["supabase"], writes, counts };
}

describe("runTool for Grizz in the app", () => {
  beforeEach(() => resetMemoryLimits());
  const people = { customers: [{ id: "a", name: "Dana", phone: "316.555.0101", email: "" }], addresses: [] };
  const grizzCtx = (db: AgentCtx["supabase"], userId = "user1"): AgentCtx => ({ supabase: db, orgId: "org1", keyId: null, userId, scopes: grizzScopes("owner") });
  it("runs without a key, logs the call as grizz with no key, and skips the per-key hourly count", async () => {
    const f = fakeDb(people);
    const r = await runTool(grizzCtx(f.db), "find_customer", { phone: "3165550101" }, "grizz");
    expect(r.ok).toBe(true);
    expect(f.counts).toEqual([]);
    expect(f.writes).toEqual([{ table: "api_activity", row: expect.objectContaining({ org_id: "org1", key_id: null, tool: "find_customer", via: "grizz", ok: true }) }]);
  });
  it("still refuses a tool outside the caller's scopes", async () => {
    const f = fakeDb(people);
    const r = await runTool(grizzCtx(f.db), "add_work_order", { source: "email", description: "x" }, "grizz");
    expect(r).toEqual({ ok: false, status: 403, error: "this key lacks the work_orders:write scope" });
    const crew = await runTool({ ...grizzCtx(f.db), scopes: grizzScopes("tech") }, "schedule_job", { job_id: JOB }, "grizz");
    expect(crew).toEqual({ ok: false, status: 403, error: "this key lacks the schedule:write scope" });
  });
  it("limits each person separately", async () => {
    const f = fakeDb(people);
    let last: ToolResult = { ok: true, data: {} };
    for (let i = 0; i < 31; i++) last = await runTool(grizzCtx(f.db), "find_customer", { phone: "3165550101" }, "grizz");
    expect(last).toEqual({ ok: false, status: 429, error: "too many calls, slow down" });
    expect((await runTool(grizzCtx(f.db, "user2"), "find_customer", { phone: "3165550101" }, "grizz")).ok).toBe(true);
  });
});
