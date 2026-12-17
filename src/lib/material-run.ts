/**
 * One shopping list for a day's jobs ("material run"), so a solo owner makes
 * one supply trip instead of one per job. Each job's list is exactly what
 * its Guide tab shows (lib/guide-shop orderShopList over makeGuide of the
 * lines the crew works, readWorkRooms), minus what was already checked off
 * there. The same item on several jobs is merged into one line with the
 * jobs named. Pure.
 *
 * Picked up (2026-12-17): the run's own checkboxes write the SAME
 * `checkedShop` keys the Guide tab ticks (one list per job, no second
 * "bought" flag), so a multi-day job stops showing its run on later days once
 * its materials are marked picked up, and a tick in either place shows in
 * both. Each line carries `refs` (which job + Guide key it came from) so a
 * merged line ticks every job it names; `pickedUp` lists what's already
 * ticked so the sheet can untick it.
 */
import { makeGuide } from "./parser";
import { readWorkRooms } from "./quote-blob";
import { orderShopList, type GuideShopItem } from "./guide-shop";
import { tryReadBlob } from "./job-blob";

export interface RunJob { id: string; property?: string | null; rooms?: unknown }
export interface RunLine {
  /** Item name as the first job lists it. */
  n: string;
  qty: number;
  /** Estimated cost, all jobs together. */
  c: number;
  trade: string;
  /** Job addresses that need it. */
  jobs: string[];
  /** Where this line came from: each job id + its Guide shop key. */
  refs: RunRef[];
}
export interface RunRef { job: string; key: string }
export interface MaterialRun {
  /** Still to buy. */
  lines: RunLine[];
  total: number;
  /** Jobs that still have something to buy. */
  jobs: number;
  /** Already marked picked up (ticked here or on the Guide tab). */
  pickedUp: RunLine[];
}

/** Same identity GuideShopTools uses for checked / removed items. */
const shopKey = (s: { n: string; room?: string; trade?: string }) =>
  `${(s.n || "").toLowerCase().trim()}|||${(s.room || "").toLowerCase().trim()}|||${(s.trade || "").toLowerCase().trim()}`;
const nameKey = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** A job's whole Guide shop list, each item marked bought or not. */
export function jobShopItems(job: RunJob): { item: GuideShopItem; key: string; done: boolean }[] {
  const blob = tryReadBlob(job.rooms);
  if (!blob) return [];
  let auto: GuideShopItem[] = [];
  try {
    auto = makeGuide(readWorkRooms(blob) as Parameters<typeof makeGuide>[0]).shop as GuideShopItem[];
  } catch { auto = []; }
  const custom = (Array.isArray(blob.customShop) ? blob.customShop : []) as GuideShopItem[];
  const checked = new Set(strs(blob.checkedShop));
  return orderShopList(auto, strs(blob.removedGuideShop), custom, shopKey)
    .filter((s) => s && typeof s.n === "string" && s.n.trim())
    .map((s) => { const key = shopKey(s); return { item: s, key, done: checked.has(key) }; });
}

/** The items one job still needs to buy (its Guide list, unchecked). */
export function jobShopList(job: RunJob): GuideShopItem[] {
  return jobShopItems(job).filter((x) => !x.done).map((x) => x.item);
}

type Entry = { item: GuideShopItem; key: string; job: string; where: string };
function mergeLines(entries: Entry[]): RunLine[] {
  const merged = new Map<string, RunLine>();
  for (const { item: s, key, job, where } of entries) {
    const k = nameKey(s.n);
    const qty = typeof s.qty === "number" && s.qty > 0 ? s.qty : 1;
    const cur = merged.get(k);
    if (cur) {
      cur.qty += qty;
      cur.c += s.c || 0;
      if (!cur.jobs.includes(where)) cur.jobs.push(where);
      cur.refs.push({ job, key });
    } else {
      merged.set(k, { n: s.n.trim(), qty, c: s.c || 0, trade: (s.trade || "").trim() || "General", jobs: [where], refs: [{ job, key }] });
    }
  }
  return [...merged.values()]
    .map((l) => ({ ...l, c: Math.round(l.c * 100) / 100, qty: Math.round(l.qty * 100) / 100 }))
    .sort((a, b) => a.trade.localeCompare(b.trade) || a.n.localeCompare(b.n));
}

export function materialRun(jobs: RunJob[]): MaterialRun {
  const open: Entry[] = [];
  const done: Entry[] = [];
  const withItems = new Set<string>();
  for (const j of jobs) {
    const where = (j.property || "").trim() || "Job";
    for (const x of jobShopItems(j)) {
      (x.done ? done : open).push({ item: x.item, key: x.key, job: j.id, where });
      if (!x.done) withItems.add(j.id);
    }
  }
  const lines = mergeLines(open);
  return {
    lines,
    total: Math.round(lines.reduce((s, l) => s + l.c, 0) * 100) / 100,
    jobs: withItems.size,
    pickedUp: mergeLines(done),
  };
}

/** The Guide keys to tick (or untick) per job for these run lines. */
export function keysByJob(lines: RunLine[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of lines) for (const r of l.refs) {
    const cur = out.get(r.job) ?? [];
    if (!cur.includes(r.key)) cur.push(r.key);
    out.set(r.job, cur);
  }
  return out;
}

/** A job's next `checkedShop` after marking `keys` picked up (on) or not
 *  (off). Null when nothing changes. Keeps every other tick as it was. */
export function nextCheckedShop(current: unknown, keys: string[], on: boolean): string[] | null {
  const cur = strs(current);
  const next = on ? [...cur, ...keys.filter((k) => !cur.includes(k))] : cur.filter((k) => !keys.includes(k));
  return next.length === cur.length && next.every((k, i) => k === cur[i]) ? null : next;
}

/** Plain text to paste into a note or text message. */
export function runText(run: MaterialRun, title: string): string {
  const out = [title];
  let trade = "";
  for (const l of run.lines) {
    if (l.trade !== trade) { trade = l.trade; out.push("", trade.toUpperCase()); }
    out.push(`[ ] ${l.qty !== 1 ? `${l.qty} × ` : ""}${l.n}${l.jobs.length > 1 ? ` (${l.jobs.length} jobs)` : ""}`);
  }
  if (run.total > 0) out.push("", `About $${Math.round(run.total)}`);
  return out.join("\n");
}
