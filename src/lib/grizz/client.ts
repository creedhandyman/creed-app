"use client";
/**
 * Ask Grizz — the phone's side. Holds the chat transcript (kept while the app
 * is open, so leaving to look at a job and coming back continues the chat) and
 * runs the step loop against /api/grizz: post the transcript, add the model's
 * turn, add the lookup results it returned, post again until done.
 *
 * The transcript only ever GROWS inside a question. A question that fails
 * partway is rolled back whole (the model's turns can't be left half-paired),
 * and its text is handed back so the box can offer it again.
 */
import { create } from "zustand";
import { apiFetch } from "../api";
import { MAX_STEPS, MAX_USER_CHARS, type Block, type ChatMessage, type ToolResultBlock } from "./turn";

export type GrizzError = "offline" | "signin" | "no_access" | "busy" | "daily_limit" | "ai_down" | "refusal" | "cut_off" | "too_long";
const KNOWN: GrizzError[] = ["no_access", "busy", "daily_limit", "ai_down", "refusal", "cut_off", "too_long"];

interface GrizzState {
  messages: ChatMessage[];
  busy: boolean;
  error: GrizzError | null;
  /** The question that failed, so the box can put it back. */
  failedText: string;
  send: (text: string, lang: string) => Promise<void>;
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

export const useGrizz = create<GrizzState>((set, get) => ({
  messages: [],
  busy: false,
  error: null,
  failedText: "",
  reset: () => { gen++; set({ messages: [], busy: false, error: null, failedText: "" }); },
  send: async (raw, lang) => {
    const text = raw.trim().slice(0, MAX_USER_CHARS);
    if (!text || get().busy) return;
    const mine = gen;
    const base = get().messages;
    let msgs: ChatMessage[] = [...base, { role: "user", content: text }];
    set({ messages: msgs, busy: true, error: null, failedText: "" });
    const fail = (error: GrizzError) => { if (mine === gen) set({ messages: base, busy: false, error, failedText: text }); };
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await apiFetch("/api/grizz", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: msgs, lang }),
        });
        const j = (await res.json().catch(() => ({}))) as { assistant?: Block[]; toolResults?: ToolResultBlock[]; done?: boolean; error?: unknown };
        if (mine !== gen) return;
        if (!res.ok || j.error || !Array.isArray(j.assistant)) return fail(errorFrom(res.status, j.error));
        msgs = [...msgs, { role: "assistant", content: j.assistant }];
        if (j.done) { set({ messages: msgs, busy: false }); return; }
        if (!Array.isArray(j.toolResults) || !j.toolResults.length) return fail("cut_off");
        msgs = [...msgs, { role: "user", content: j.toolResults }];
        set({ messages: msgs });
      }
      // Still looking things up after MAX_STEPS rounds: stop rather than spin.
      fail("cut_off");
    } catch {
      fail("offline");
    }
  },
}));
