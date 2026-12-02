"use client";
/**
 * Ask Grizz — where the chat is open from. ONE chat for the whole app
 * (components/GrizzHost.tsx, mounted by AppShell): the button in every screen
 * header, the More tile and Home's brief row all just call `openChat`.
 *
 * `ask` is a question to send as the chat opens ("Give me today's brief.");
 * the chat takes it once (`takeAsk`).
 */
import { create } from "zustand";

interface GrizzUi {
  /** A host is on screen (the signed-in app, not Settings or a public page). */
  hosted: boolean;
  open: boolean;
  guide: boolean;
  ask: string;
  setHosted: (on: boolean) => void;
  openChat: (ask?: string) => void;
  closeChat: () => void;
  openGuide: () => void;
  closeGuide: () => void;
  takeAsk: () => string;
}

export const useGrizzUi = create<GrizzUi>((set, get) => ({
  hosted: false,
  open: false,
  guide: false,
  ask: "",
  setHosted: (hosted) => set(hosted ? { hosted } : { hosted, open: false, guide: false, ask: "" }),
  openChat: (ask) => set({ open: true, guide: false, ask: typeof ask === "string" ? ask.trim() : "" }),
  closeChat: () => set({ open: false, ask: "" }),
  openGuide: () => set({ open: false, guide: true, ask: "" }),
  closeGuide: () => set({ guide: false }),
  takeAsk: () => { const ask = get().ask; if (ask) set({ ask: "" }); return ask; },
}));
