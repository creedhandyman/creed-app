/**
 * One shopping list for a day's jobs ("material run"), so a solo owner makes
 * one supply trip instead of one per job. Each job's list is exactly what
 * its Guide tab shows (lib/guide-shop orderShopList over makeGuide of the
 * lines the crew works, readWorkRooms), minus what was already checked off
 * there. The same item on several jobs is merged into one line with the
 * jobs named. Pure.
 */
import { makeGuide } from "./parser";
import { readWorkRooms } from "./quote-blob";
import { orderShopList, type GuideShopItem } from "./guide-shop";
import { tryReadBlob } from "./job-blob";
import { usd } from "@/lib/money";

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
}
export interface MaterialRun { lines: RunLine[]; total: number; jobs: number }

/** Same identity GuideShopTools uses for checked / removed items. */
const shopKey = (s: { n: string; room?: string; trade?: string }) =>
  `${(s.n || "").toLowerCase().trim()}|||${(s.room || "").toLowerCase().trim()}|||${(s.trade || "").toLowerCase().trim()}`;
const nameKey = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The items one job still needs to buy (its Guide list, unchecked). */
export function jobShopList(job: RunJob): GuideShopItem[] {
  const blob = tryReadBlob(job.rooms);
  if (!blob) return [];
  let auto: GuideShopItem[] = [];
  try {
    auto = makeGuide(readWorkRooms(blob) as Parameters<typeof makeGuide>[0]).shop as GuideShopItem[];
  } catch { auto = []; }
  const custom = (Array.isArray(blob.customShop) ? blob.customShop : []) as GuideShopItem[];
  const checked = new Set(strs(blob.checkedShop));
  return orderShopList(auto, strs(blob.removedGuideShop), custom, shopKey)
    .filter((s) => s && typeof s.n === "string" && s.n.trim() && !checked.has(shopKey(s)));
}

export function materialRun(jobs: RunJob[]): MaterialRun {
  const merged = new Map<string, RunLine>();
  let withItems = 0;
  for (const j of jobs) {
    const list = jobShopList(j);
    if (list.length) withItems++;
    const where = (j.property || "").trim() || "Job";
    for (const s of list) {
      const k = nameKey(s.n);
      const qty = typeof s.qty === "number" && s.qty > 0 ? s.qty : 1;
      const cur = merged.get(k);
      if (cur) {
        cur.qty += qty;
        cur.c += s.c || 0;
        if (!cur.jobs.includes(where)) cur.jobs.push(where);
      } else {
        merged.set(k, { n: s.n.trim(), qty, c: s.c || 0, trade: (s.trade || "").trim() || "General", jobs: [where] });
      }
    }
  }
  const lines = [...merged.values()]
    .map((l) => ({ ...l, c: Math.round(l.c * 100) / 100, qty: Math.round(l.qty * 100) / 100 }))
    .sort((a, b) => a.trade.localeCompare(b.trade) || a.n.localeCompare(b.n));
  return { lines, total: Math.round(lines.reduce((s, l) => s + l.c, 0) * 100) / 100, jobs: withItems };
}

/** Plain text to paste into a note or text message. */
export function runText(run: MaterialRun, title: string): string {
  const out = [title];
  let trade = "";
  for (const l of run.lines) {
    if (l.trade !== trade) { trade = l.trade; out.push("", trade.toUpperCase()); }
    out.push(`[ ] ${l.qty !== 1 ? `${l.qty} × ` : ""}${l.n}${l.jobs.length > 1 ? ` (${l.jobs.length} jobs)` : ""}`);
  }
  if (run.total > 0) out.push("", `About ${usd(run.total)}`);
  return out.join("\n");
}
