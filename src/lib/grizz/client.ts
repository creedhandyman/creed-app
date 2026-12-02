"use client";
/**
 * Ask Grizz — the phone's side. Holds the chat transcript (kept while the app
 * is open, so leaving to look at a job and coming back continues the chat) and
 * runs the step loop against /api/grizz: post the transcript, add the model's
 * turn, add the lookup results it returned, post again until done.
 *
 * When a step comes back with PENDING actions the loop stops: the transcript
 * ends on Grizz's turn and the chat shows a confirm card per action. Once
 * every card is answered, `decide` posts the approved ids (`act: true`, no AI
 * call), adds the results and carries on. Typing a new message instead
 * cancels the waiting cards and sends the message with them.
 *
 * A question that fails before anything was changed is rolled back whole and
 * its text handed back. After a confirmed action the transcript is KEPT (the
 * change really happened) and "Try again" continues from there.
 */
import { create } from "zustand";
import { apiFetch } from "../api";
import { useStore } from "../store";
import {
  MAX_STEPS, MAX_USER_CHARS, blockedBlock, declinedBlock, isPhoneAction,
  type Block, type ChatMessage, type JobLabel, type PendingAction, type TextBlock, type ToolResultBlock,
} from "./turn";
import { applyWeek, buildWeek, type BuiltWeek } from "./week-client";

export type GrizzError = "offline" | "signin" | "no_access" | "busy" | "daily_limit" | "ai_down" | "refusal" | "cut_off" | "too_long" | "act_unknown";
const KNOWN: GrizzError[] = ["no_access", "busy", "daily_limit", "ai_down", "refusal", "cut_off", "too_long"];

interface GrizzState {
  messages: ChatMessage[];
  busy: boolean;
  /** Running confirmed actions right now (the cards show "Working…"). */
  acting: boolean;
  error: GrizzError | null;
  /** The question that failed, so the box can put it back. */
  failedText: string;
  /** The error came after a kept change: "Try again" continues, it doesn't re-ask. */
  canResume: boolean;
  /** Actions waiting on their cards, the lookups that came with them, and the answers so far. */
  pending: PendingAction[];
  held: ToolResultBlock[];
  choices: Record<string, boolean>;
  /** Who / where for every action card shown in this chat, by tool-call id. */
  labels: Record<string, JobLabel>;
  /** Week plans built on this phone, by tool-call id (their cards draw them). */
  plans: Record<string, BuiltWeek>;
  /** Building a week plan right now: how far the address lookups are. */
  planning: { done: number; of: number } | null;
  send: (text: string, lang: string) => Promise<void>;
  decide: (id: string, yes: boolean, lang: string) => Promise<void>;
  resume: (lang: string) => Promise<void>;
  reset: () => void;
}

/** Bumped by reset(): a reply that lands after "New chat" is dropped. */
let gen = 0;

function errorFrom(status: number, code: unknown): GrizzError {
  if (typeof code === "string" && (KNOWN as string[]).includes(code)) return code as GrizzError;
  if (status === 401) return "signin";
  if (status === 403) return "no_access";
  if (status === 413) return "too_long";
  if (status === 429 || status === 503) return "busy";
  return "ai_down";
}

const EMPTY = { messages: [] as ChatMessage[], busy: false, acting: false, error: null, failedText: "", canResume: false, pending: [] as PendingAction[], held: [] as ToolResultBlock[], choices: {}, labels: {}, plans: {} as Record<string, BuiltWeek>, planning: null as { done: number; of: number } | null };

export const useGrizz = create<GrizzState>((set, get) => {
  /** The step loop from a transcript that ends on the user. */
  const run = async (start: ChatMessage[], lang: string, mine: number, fail: (e: GrizzError) => void) => {
    let msgs = start;
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await apiFetch("/api/grizz", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: msgs, lang }),
        });
        const j = (await res.json().catch(() => ({}))) as { assistant?: Block[]; toolResults?: ToolResultBlock[]; pending?: PendingAction[]; done?: boolean; error?: unknown };
        if (mine !== gen) return;
        if (!res.ok || j.error || !Array.isArray(j.assistant)) return fail(errorFrom(res.status, j.error));
        msgs = [...msgs, { role: "assistant", content: j.assistant }];
        if (j.done) { set({ messages: msgs, busy: false }); return; }
        let results = Array.isArray(j.toolResults) ? j.toolResults : [];
        let pending = Array.isArray(j.pending) ? j.pending : [];
        // A week plan is built here, on the phone, before its card can show.
        // One with nothing to book is answered at once instead of carded.
        const weeks = pending.filter((p) => isPhoneAction(p.name));
        if (weeks.length) {
          set({ messages: msgs });
          const plans = { ...get().plans };
          for (const p of weeks) {
            set({ planning: { done: 0, of: 0 } });
            const built = await buildWeek(p.input, (done, of) => { if (mine === gen) set({ planning: { done, of } }); });
            if (mine !== gen) return;
            if (built.ok) plans[p.id] = built.week;
            else { results = [...results, blockedBlock(p.id, built.error)]; pending = pending.filter((x) => x.id !== p.id); }
          }
          set({ plans, planning: null });
        }
        if (pending.length) {
          // Stop and wait for the cards. The transcript ends on Grizz's turn.
          const labels = { ...get().labels };
          for (const p of pending) if (p.job) labels[p.id] = p.job;
          set({ messages: msgs, busy: false, pending, held: results, choices: {}, labels });
          return;
        }
        if (!results.length) return fail("cut_off");
        msgs = [...msgs, { role: "user", content: results }];
        set({ messages: msgs });
      }
      // Still looking things up after MAX_STEPS rounds: stop rather than spin.
      fail("cut_off");
    } catch {
      if (mine === gen) { set({ planning: null }); fail("offline"); }
    }
  };

  return {
    ...EMPTY,
    reset: () => { gen++; set({ ...EMPTY }); },

    send: async (raw, lang) => {
      const text = raw.trim().slice(0, MAX_USER_CHARS);
      const before = get();
      if (!text || before.busy) return;
      const mine = gen;
      const last = before.messages[before.messages.length - 1];
      let msgs: ChatMessage[];
      if (before.pending.length) {
        // Typed instead of tapping: the waiting actions are cancelled and the
        // message rides along with their answers.
        msgs = [...before.messages, { role: "user", content: [...before.held, ...before.pending.map((p) => declinedBlock(p.id)), { type: "text", text }] }];
      } else if (last && last.role === "user" && Array.isArray(last.content)) {
        // After a kept change whose follow-up failed: add to that same turn.
        const more: (TextBlock | ToolResultBlock)[] = [...last.content, { type: "text", text }];
        msgs = [...before.messages.slice(0, -1), { role: "user", content: more }];
      } else {
        msgs = [...before.messages, { role: "user", content: text }];
      }
      set({ messages: msgs, busy: true, error: null, failedText: "", canResume: false, pending: [], held: [], choices: {} });
      await run(msgs, lang, mine, (error) => {
        if (mine !== gen) return;
        set({ messages: before.messages, pending: before.pending, held: before.held, choices: {}, busy: false, error, failedText: text, canResume: before.canResume });
      });
    },

    decide: async (id, yes, lang) => {
      const s = get();
      if (s.busy || !s.pending.some((p) => p.id === id)) return;
      const choices = { ...s.choices, [id]: yes };
      if (s.pending.some((p) => choices[p.id] === undefined)) { set({ choices }); return; }
      const mine = gen;
      const picked = s.pending.filter((p) => choices[p.id]);
      // The server runs its own actions; a week plan is written from here.
      const approved = picked.filter((p) => !isPhoneAction(p.name)).map((p) => p.id);
      const mineToRun = picked.filter((p) => isPhoneAction(p.name));
      set({ choices, busy: true, acting: picked.length > 0, error: null, failedText: "" });
      let acted: ToolResultBlock[];
      if (!approved.length) {
        acted = s.pending.map((p) => declinedBlock(p.id));
      } else {
        try {
          const res = await apiFetch("/api/grizz", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ act: true, messages: s.messages, approved }),
          });
          const j = (await res.json().catch(() => ({}))) as { toolResults?: ToolResultBlock[]; error?: unknown };
          if (mine !== gen) return;
          if (!res.ok || !Array.isArray(j.toolResults) || !j.toolResults.length) {
            // Refused before anything ran (signed out, too fast): safe to tap again.
            set({ busy: false, acting: false, choices: {}, error: res.status >= 500 ? "act_unknown" : errorFrom(res.status, j.error) });
            return;
          }
          // One answer per waiting card, no more: an action refused before it
          // became a card was already answered with the lookups (held).
          const got = new Map(j.toolResults.map((r) => [r.tool_use_id, r]));
          acted = s.pending.map((p) => got.get(p.id) || { type: "tool_result" as const, tool_use_id: p.id, content: JSON.stringify({ error: "No answer came back for this one. Tell them to check the job." }), is_error: true });
        } catch {
          // The request may or may not have landed: say so, keep the cards.
          if (mine === gen) set({ busy: false, acting: false, choices: {}, error: "act_unknown" });
          return;
        }
      }
      // Confirmed week plans, written the way the Dispatch screen writes its own.
      for (const p of mineToRun) {
        const done = await applyWeek(p.id, s.plans[p.id]);
        if (mine !== gen) return;
        acted = acted.map((r) => (r.tool_use_id === p.id ? done : r));
      }
      // Show the change in the rest of the app without waiting for the poll.
      if (picked.length) void useStore.getState().loadAll().catch(() => {});
      const msgs: ChatMessage[] = [...s.messages, { role: "user", content: [...s.held, ...acted] }];
      set({ messages: msgs, pending: [], held: [], choices: {}, acting: false });
      // From here the transcript is kept whatever happens: the change is real.
      await run(msgs, lang, mine, (error) => { if (mine === gen) set({ busy: false, error, failedText: "", canResume: true }); });
    },

    resume: async (lang) => {
      const s = get();
      const last = s.messages[s.messages.length - 1];
      if (s.busy || !last || last.role !== "user") return;
      const mine = gen;
      set({ busy: true, error: null, failedText: "" });
      await run(s.messages, lang, mine, (error) => { if (mine === gen) set({ busy: false, error, failedText: "", canResume: true }); });
    },
  };
});
