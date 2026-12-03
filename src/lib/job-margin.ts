/**
 * Live job margin — while a job is being worked, how the hours and materials
 * used so far compare with what was quoted, so the owner sees a job heading
 * over BEFORE it goes over (Jobs card + job screen, components/JobMargin.tsx).
 *
 * PURE (tested in src/__tests__/job-margin.test.ts): the caller passes the
 * job's own rows (lib/job-entries entriesForJob / receiptsForJob) and gets
 * numbers and a state back. Nothing is fetched or written.
 *
 * Rules:
 *  - Quoted numbers come from `jobMoney` (the same ones the job screen shows).
 *    A measure with nothing quoted has state "none" and no bar.
 *  - Hours so far = closed shifts + a shift still OPEN, counted up to now (an
 *    open shift has `hours: 0` on its row until clock-out, so it used to count
 *    for nothing while the job was actually running). An open shift is capped
 *    at MAX_OPEN_HOURS so a forgotten clock-out can't fake a blown budget.
 *  - Materials so far = the job's receipts (refunds subtract). They are COST;
 *    the quoted materials figure is the customer's price (cost + markup), so
 *    reaching 100% means the markup is gone, which is exactly "over".
 *  - State per measure: "ok" below WARN_AT (80%), "warn" from 80% to 100%,
 *    "over" above 100%.
 *  - Pace (hours only): with at least MIN_TASKS work-order tasks and at least
 *    a quarter of them ticked, hours ÷ share-done is where the job is heading.
 *    Heading more than 10% past the quote turns an "ok" bar to "warn".
 *  - Profit so far = price − labor pay − materials (recorded pay, else hours ×
 *    the person's current rate; a person with no rate costs $0 and is counted
 *    in `unratedHrs`, lib/pay.ts rule). It is a running figure, not the final
 *    one: Financials (`profitSnapshot`) stays the place for booked profit.
 */
import { jobMoney } from "./quote-totals";
import { readBlob } from "./job-blob";

export type MeterState = "none" | "ok" | "warn" | "over";

export interface Meter {
  quoted: number;
  actual: number;
  /** actual ÷ quoted, 0 when nothing is quoted. Not capped (1.4 = 40% over). */
  ratio: number;
  state: MeterState;
}

export interface JobMargin {
  hours: Meter;
  materials: Meter;
  /** The worse of the two. */
  state: MeterState;
  /** Hours are "warn" because of the pace, not because 80% is used. */
  pace: boolean;
  /** Where the hours are heading at this pace (null = not enough to tell). */
  projectedHrs: number | null;
  tasksDone: number;
  tasksTotal: number;
  /** Hours on a shift still open, already inside hours.actual. */
  openHrs: number;
  laborCost: number;
  /** Hours worked by people with no pay rate (their labor shows as $0). */
  unratedHrs: number;
  price: number;
  /** price − labor − materials so far; null when the job has no price. */
  profit: number | null;
  /** Anything worth drawing: something quoted and something used or running. */
  show: boolean;
}

export const WARN_AT = 0.8;
export const MAX_OPEN_HOURS = 16;
const MIN_TASKS = 4;
const MIN_DONE_SHARE = 0.25;
const PACE_SLACK = 1.1;

export interface MarginEntry { user_id?: string | null; hours?: number | null; amount?: number | null; start_time?: string | null; end_time?: string | null }
export interface MarginReceipt { amount?: number | null }

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n: number) => Math.round(n * 100) / 100;

function meter(quoted: number, actual: number): Meter {
  if (!(quoted > 0)) return { quoted: 0, actual, ratio: 0, state: "none" };
  const ratio = actual / quoted;
  // A hair over from rounding (8.004 of 8 h) is not "over".
  const state: MeterState = ratio > 1.005 ? "over" : ratio >= WARN_AT ? "warn" : "ok";
  return { quoted, actual, ratio, state };
}

const RANK: Record<MeterState, number> = { none: 0, ok: 1, warn: 2, over: 3 };

export function jobMargin(input: {
  job: { rooms?: unknown; total?: unknown; total_labor?: unknown; total_mat?: unknown; total_hrs?: unknown };
  entries?: MarginEntry[];
  receipts?: MarginReceipt[];
  /** Pay rate per user id (profiles). */
  rates?: Map<string, number>;
  /** Paid hours whose rows were deleted by an old pay run (Jobs getJobLabor). */
  recovered?: { hrs: number; cost: number };
  now: number;
}): JobMargin {
  const { job, now } = input;
  const money = jobMoney(job);
  const rateOf = (id?: string | null) => Math.max(0, num(id ? input.rates?.get(id) : 0));

  let hrs = num(input.recovered?.hrs), laborCost = num(input.recovered?.cost), openHrs = 0, unratedHrs = 0;
  for (const e of input.entries || []) {
    let h = num(e.hours);
    const start = e.start_time ? Date.parse(e.start_time) : NaN;
    const open = !e.end_time && Number.isFinite(start) && h <= 0;
    if (open) {
      h = Math.min(MAX_OPEN_HOURS, Math.max(0, (now - start) / 3_600_000));
      openHrs += h;
    }
    if (h <= 0) continue;
    hrs += h;
    const pay = !open && num(e.amount) > 0 ? num(e.amount) : h * rateOf(e.user_id);
    if (pay <= 0) unratedHrs += h;
    laborCost += pay;
  }

  const matCost = (input.receipts || []).reduce((s, r) => s + num(r.amount), 0);

  const hours = meter(num(money.hrs), round2(hrs));
  const materials = meter(num(money.mat), round2(Math.max(0, matCost)));

  // Pace: share of the work order ticked off vs share of the hours used.
  let tasksDone = 0, tasksTotal = 0;
  try {
    const wo = (readBlob(job.rooms) as { workOrder?: unknown }).workOrder;
    if (Array.isArray(wo)) { tasksTotal = wo.length; tasksDone = wo.filter((w) => (w as { done?: unknown })?.done === true).length; }
  } catch { /* no work order */ }
  let projectedHrs: number | null = null, pace = false;
  const share = tasksTotal >= MIN_TASKS ? tasksDone / tasksTotal : 0;
  if (hours.state !== "none" && hrs > 0 && share >= MIN_DONE_SHARE && share < 1) {
    projectedHrs = round2(hrs / share);
    if (hours.state === "ok" && projectedHrs > hours.quoted * PACE_SLACK) { hours.state = "warn"; pace = true; }
  }

  const price = num(money.total);
  return {
    hours, materials,
    state: RANK[hours.state] >= RANK[materials.state] ? hours.state : materials.state,
    pace, projectedHrs, tasksDone, tasksTotal,
    openHrs: round2(openHrs),
    laborCost: round2(laborCost),
    unratedHrs: round2(unratedHrs),
    price,
    profit: price > 0 ? round2(price - laborCost - Math.max(0, matCost)) : null,
    show: (hours.state !== "none" || materials.state !== "none") && (hrs > 0 || matCost > 0),
  };
}
