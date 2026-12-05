"use client";
/**
 * Goodwill refunds per job, for the revenue figures (lib/financials
 * jobRevenue). Fetched once and shared by every screen for a few minutes;
 * a tech (403) or an offline read just means no adjustment.
 */
import { useEffect, useState } from "react";
import { apiFetch } from "./api";
import type { RefundAdjust } from "./financials";

const FRESH_MS = 5 * 60 * 1000;
let cache: { at: number; data: RefundAdjust } | null = null;
let inflight: Promise<RefundAdjust> | null = null;

async function load(): Promise<RefundAdjust> {
  if (cache && Date.now() - cache.at < FRESH_MS) return cache.data;
  if (!inflight) {
    inflight = apiFetch("/api/financials/refunds")
      .then(async (r) => (r.ok ? (((await r.json()) as { refunds?: RefundAdjust }).refunds || {}) : {}))
      .catch(() => ({}))
      .then((data) => { cache = { at: Date.now(), data }; inflight = null; return data; });
  }
  return inflight;
}

export function useRefundAdjust(enabled = true): RefundAdjust {
  const [data, setData] = useState<RefundAdjust>(() => cache?.data || {});
  useEffect(() => {
    if (!enabled) return;
    let on = true;
    void load().then((d) => { if (on) setData(d); });
    return () => { on = false; };
  }, [enabled]);
  return data;
}
