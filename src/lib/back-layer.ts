"use client";
import { useEffect, useRef } from "react";

/**
 * Hardware/gesture BACK for in-screen levels (Android PWA).
 *
 * AppShell gives each PAGE a history entry, but screens like Jobs (list →
 * job detail → work order) and Operations (hub → area → customer) switch
 * levels with plain state — so system back skipped every level and left the
 * section. `useBackLayer(open, close)` gives a level its own history entry
 * while it's open:
 *   - system back pops the entry → the TOPMOST open layer's `close()` runs;
 *   - closing in-app (a chevron, a Done button) consumes the entry with
 *     history.back() so the stack never drifts;
 *   - unmounting with the layer open (navigating to another page) leaves the
 *     entry — never calls history.back(), which would undo that navigation;
 *   - a React StrictMode remount (dev double-invoke) keeps the same entry.
 * The close-vs-unmount-vs-remount decision is deferred one tick, because an
 * effect cleanup can't tell them apart at the moment it runs.
 * Layer entries copy the underlying history.state (incl. AppShell's
 * creedPage), so AppShell's own popstate handler stays on the same page.
 *
 * HARD STOP (2026-12-02): back retraces ONE step; a second back in a row (no
 * tap in between) goes Home instead of walking further, so going back and
 * forth between tabs can't be replayed as a loop. Every entry carries its
 * depth (`creedDepth`, stamped by `pushEntry`), so Home can be reached by
 * unwinding to the bottom entry — the back after that leaves the app. Only the
 * phone's back counts: an in-app ← is a tap, which starts the count over.
 * A layer with `hold` (a quote still building, a Voice Walk) is never skipped.
 */

interface Layer { id: number; close: () => void; holds: () => boolean }
const stack: Layer[] = [];
let nextId = 1;
let ignorePops = 0;
let backs = 0;                       // system backs since the last tap
let stopEvent: Event | null = null;  // the popstate that was turned into Home
let unwinding = false;               // travelling to the bottom entry

const stateNow = (): Record<string, unknown> => {
  const s = window.history.state;
  return s && typeof s === "object" ? s : {};
};

/** pushState that records how deep the entry sits. */
export function pushEntry(data: Record<string, unknown>): void {
  window.history.pushState({ ...data, creedDepth: (Number(stateNow().creedDepth) || 0) + 1 }, "");
}

/** A move forward: the next back is a first back again. */
export function resetBackCount(): void { backs = 0; }

/** True for a popstate that must show Home, not the entry it landed on (the
 *  stopped back, then the arrival at the bottom entry). */
export function isBackStop(e: Event): boolean { return e === stopEvent; }

function onPopState(e: PopStateEvent): void {
  if (ignorePops > 0) { // our own quiet history travel
    ignorePops--;
    if (unwinding) { unwinding = false; stopEvent = e; }
    return;
  }
  const top = stack[stack.length - 1];
  if (top?.holds()) {
    backs = 0;
    stack.pop();
    top.close();
    return;
  }
  if (++backs < 2) {
    stack.pop()?.close();
    return;
  }
  backs = 0;
  stopEvent = e;
  stack.length = 0; // the screen restarts at Home: nothing left to close
  const depth = Number((e.state as { creedDepth?: number } | null)?.creedDepth) || 0;
  if (depth > 0) {
    ignorePops++;
    unwinding = true;
    window.history.go(-depth);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", onPopState);
  // "click", not pointer/touch down: Android's back swipe starts as a touch on
  // the page but never becomes a click.
  window.addEventListener("click", resetBackCount, true);
}

export function useBackLayer(open: boolean, close: () => void, opts?: { hold?: boolean }): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  const holdRef = useRef(false);
  holdRef.current = !!opts?.hold;
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; };
  }, []);
  // History entry this hook owns (layer id), and a deferred "consume it".
  const entryId = useRef<number | null>(null);
  const pendingBack = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) return;
    if (pendingBack.current && entryId.current !== null) {
      // Remounted right after a cleanup (StrictMode) — keep our entry.
      clearTimeout(pendingBack.current);
      pendingBack.current = null;
    } else {
      entryId.current = nextId++;
      pushEntry({ ...stateNow(), creedLayer: entryId.current });
    }
    const id = entryId.current!;
    stack.push({ id, holds: () => holdRef.current, close: () => { entryId.current = null; closeRef.current(); } });

    return () => {
      const i = stack.findIndex((l) => l.id === id);
      if (i < 0) return; // popped by system back — its entry is already gone
      stack.splice(i, 1);
      pendingBack.current = setTimeout(() => {
        pendingBack.current = null;
        if (unmounted.current) { entryId.current = null; return; } // left the page
        entryId.current = null;
        ignorePops++;              // closed in-app → consume our entry quietly
        window.history.back();
      }, 0);
    };
  }, [open]);
}
