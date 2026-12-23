"use client";
/**
 * Look up a list of addresses for the drive-time hints: the same free map
 * lookup and forever-cache as everywhere else (lib/geo), but
 *  - one queue for the whole app screen, a second apart (the service's rule);
 *  - an address the map doesn't know isn't asked again for a week;
 *  - with no signal, what's already saved on the phone still answers.
 */
import { cityContext, hasGeocodeCache, lookupAddress } from "./geo";
import type { LatLng } from "./route-plan";

// A miss counts for the city it was asked with: adding the business address
// (which says where to look) asks again.
const MISS_KEY = "c_geo2_miss";
const MISS_MS = 7 * 24 * 3600_000;
const GAP_MS = 1100;

/** Same normalising as the location cache, so one address = one entry. */
export const addrKey = (a: string) => a.trim().toLowerCase().replace(/[^\w]/g, "");

function misses(): Record<string, number> {
  try {
    const all = JSON.parse(localStorage.getItem(MISS_KEY) || "{}") as Record<string, number>;
    return Object.fromEntries(Object.entries(all).filter(([, at]) => Date.now() - at < MISS_MS));
  } catch { return {}; }
}
function noteMiss(k: string): void {
  try { localStorage.setItem(MISS_KEY, JSON.stringify({ ...misses(), [k]: Date.now() })); } catch { /* storage full */ }
}

export interface Located {
  /** By addrKey. null = the map doesn't know it. Absent = couldn't ask. */
  points: Map<string, LatLng | null>;
  /** Some addresses couldn't be asked about (no signal, service down). */
  failed: boolean;
}

let chain: Promise<unknown> = Promise.resolve();
let lastAsk = 0;

/** `alive` = still wanted; a closed sheet stops asking. `onStep` gets the
 *  points so far after each new lookup, and how many are left. */
export function locateAll(addrs: string[], orgAddress: string | null | undefined, alive: () => boolean, onStep?: (soFar: Located, left: number) => void): Promise<Located> {
  const run = async (): Promise<Located> => {
    const out: Located = { points: new Map(), failed: false };
    const ctx = cityContext(orgAddress);
    const known = misses();
    const ask: string[] = [];
    const seen = new Set<string>();
    for (const raw of addrs) {
      const a = (raw || "").trim();
      const k = addrKey(a);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      if (hasGeocodeCache(a)) { const r = await lookupAddress(a, ctx); if (typeof r !== "string") out.points.set(k, r); }
      else if (known[`${k}|${ctx}`]) out.points.set(k, null);
      else ask.push(a);
    }
    if (ask.length) onStep?.(out, ask.length);
    for (let i = 0; i < ask.length && alive(); i++) {
      if (typeof navigator !== "undefined" && navigator.onLine === false) { out.failed = true; break; }
      const wait = lastAsk + GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (!alive()) break;
      const r = await lookupAddress(ask[i], ctx);
      lastAsk = Date.now();
      if (r === "failed") {
        out.failed = true;
        break; // the service or the signal is down: don't keep knocking
      }
      if (r === "none") noteMiss(`${addrKey(ask[i])}|${ctx}`);
      out.points.set(addrKey(ask[i]), r === "none" ? null : r);
      onStep?.({ points: new Map(out.points), failed: false }, ask.length - i - 1);
    }
    return out;
  };
  const p = chain.then(run, run);
  chain = p;
  return p;
}
