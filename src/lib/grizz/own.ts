/**
 * Ask Grizz — the tools only Grizz has (phase 3), and their pure rules. The
 * agent API's tools serve outside assistants too; these answer questions and
 * take actions that only make sense for someone signed in to the app: who is
 * on the clock, profit, payroll due, move a visit, add a lead.
 *
 * No database here: lib/grizz/tools.ts loads the rows and calls these, and
 * grizz-own.test.ts tests them. Money comes from the app's ONE home for each
 * rule (financials.profitSnapshot, pay.unpaidFor), never re-derived.
 */
import { parseSchedCrew, parseSchedTime } from "../day-plan";
import { stripNoteParts } from "../dispatch-week";
import { cleanTime, isUuid, isYmd, scheduleNote, type Checked } from "../agent/plan";
import { unpaidFor } from "../pay";
import { canChangeOrder, cleanCoInput } from "../change-orders";
import type { JobMargin } from "../job-margin";
import type { TimeEntry } from "../types";
import type { ToolDefLike } from "./turn";

const prop = (type: string, description: string, extra: Record<string, unknown> = {}) => ({ type, description, ...extra });

export const PROFIT_PERIODS = ["this_week", "this_month", "last_30_days", "this_year"] as const;
export type ProfitPeriod = (typeof PROFIT_PERIODS)[number];

export const GRIZZ_OWN_TOOLS: ToolDefLike[] = [
  {
    name: "whos_on_clock",
    scope: "schedule:read",
    description: "Who is clocked in RIGHT NOW (name, the job they clocked in at, since when, hours so far) and the hours each person has finished today. A shift open more than 16 hours is flagged as probably a forgotten clock-out. Use for \"who's working\", \"is Alex on the clock\", \"how many hours today\".",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "profit_summary",
    scope: "billing:read",
    description: "Revenue and net profit for a period, by the same rules as the Financials screen: revenue = jobs that are complete, invoiced or paid; minus materials (receipts when there are any, else materials charged) and crew labor on those finished jobs. Also labor still owed to the crew and labor spent on jobs not finished yet. Periods run from their first day through today.",
    inputSchema: {
      type: "object",
      properties: { period: prop("string", "Which period (default this_month = calendar month to date)", { enum: [...PROFIT_PERIODS] }) },
    },
  },
  {
    name: "payroll_due",
    scope: "billing:read",
    description: "What the next payroll run would pay: each person's unpaid hours times their pay rate, and the total. A person with no pay rate set shows hours but $0 (set the rate in Operations → Team). Read-only: paying happens in Operations → Payroll.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "move_visit",
    scope: "schedule:write",
    description: "Move ONE existing visit of a job from one day to another, keeping its time, crew and note unless new ones are given. Use when a visit is already on the calendar and needs a different day. (To add a visit, or change the time or crew of a visit on the same day, use schedule_job.) Fails if the job has no visit on from_date or already has one on to_date. Never notifies the customer or the crew.",
    inputSchema: {
      type: "object",
      required: ["job_id", "from_date", "to_date"],
      properties: {
        job_id: prop("string", "The job id"),
        from_date: prop("string", "The day the visit is on now, YYYY-MM-DD"),
        to_date: prop("string", "The day to move it to, YYYY-MM-DD"),
        time: prop("string", "New start time, e.g. 09:00 or 2:30 pm (omit to keep the current one)"),
        crew: prop("array", "New crew, names exactly as in Creed (omit to keep the current crew)", { items: { type: "string" } }),
      },
    },
  },
  {
    name: "plan_week",
    scope: "schedule:write",
    description: "Plan a whole week at once with the route planner: books EVERY approved job still waiting for a day onto the crew's calendars, choosing who goes, which day, what order and what time so driving is shortest, around what is already booked (booked visits keep their promised times and crews; ones with no time or tech get one). Use for \"plan the week\", \"schedule everything that's waiting\", \"give me the best routes\", \"build next week's schedule\". Call it straight away, without looking up slots or jobs first: the phone builds the plan and shows the whole week (each day, each tech, stops in order with times) on one card, and nothing is booked until they confirm. Pass only what they asked to change; everything else uses their Dispatch settings (weekdays still ahead, everyone working, their usual hours). For one job, use schedule_job instead.",
    inputSchema: {
      type: "object",
      properties: {
        week: prop("string", "\"this\", \"next\", or any date in the week (YYYY-MM-DD). Omit for this week (next week when this one has no days left)."),
        days: prop("array", "Days to plan, from mon tue wed thu fri sat. Omit for Monday to Friday.", { items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat"] } }),
        crew: prop("array", "Who is working, by name. Omit for everyone (approved time off is already respected).", { items: { type: "string" } }),
        start_time: prop("string", "Day starts, e.g. 08:00. Omit for their usual start."),
        end_time: prop("string", "Day ends, e.g. 17:00. Omit for their usual end."),
        include_quotes: prop("boolean", "Also book quoted jobs the customer has not approved yet (default false)."),
        replan_booked: prop("boolean", "Allow already-booked one-person visits to move to another day or tech to cut driving (default false: booked visits stay on their day)."),
        leave_out_job_ids: prop("array", "Waiting jobs to leave out of this plan, by job id.", { items: { type: "string" } }),
      },
    },
  },
  {
    name: "add_lead",
    scope: "jobs:write",
    description: "Add a NEW lead from what the person tells you (a call they just took, someone they met): the customer's name, what they need, and any phone, email or address given. Links to an existing customer with the same phone or email, otherwise adds the customer. Never invent a phone, email or address: leave out what you weren't told. Nothing is sent to the customer. Next step is usually draft_quote.",
    inputSchema: {
      type: "object",
      required: ["customer_name", "description"],
      properties: {
        customer_name: prop("string", "The customer's name"),
        description: prop("string", "What they need done, in the person's words"),
        phone: prop("string", "Phone, if given"),
        email: prop("string", "Email, if given"),
        street: prop("string", "Street address, if given"), city: prop("string", "City"), state: prop("string", "State"), zip: prop("string", "ZIP"),
      },
    },
  },
  {
    name: "job_budget",
    scope: "billing:read",
    description: "How jobs being worked are tracking against their quote, by the same rules as the bars on the job screen: hours used vs hours quoted (a shift still open counts up to now), materials bought (receipts) vs materials quoted, where the hours are heading at the current pace, and profit so far. With no job_id: every scheduled or active job that is CLOSE to its quote (80% or more used, or heading over) or already OVER, worst first, plus how many are on track. With job_id: that one job, whatever its state. Use for \"which jobs are running over\", \"are we on budget at the Miller job\", \"how many hours are left on ...\".",
    inputSchema: { type: "object", properties: { job_id: prop("string", "One job to check (omit for every job being worked)") } },
  },
  {
    name: "add_change_order",
    scope: "jobs:write",
    description: "Write up a change order on a job whose quote is already approved: extra work found or asked for after the fact (or a credit, as a negative price). It is saved as a DRAFT on the job. It is never sent to the customer and never changes the job's price here: they send it or mark it approved from the job's Money → Change orders. Use the price they told you; never make one up (leave amount out if they gave none, and it is saved with no price for them to fill in). Only for jobs that are accepted, scheduled, active, complete or invoiced.",
    inputSchema: {
      type: "object",
      required: ["job_id", "title"],
      properties: {
        job_id: prop("string", "The job id"),
        title: prop("string", "The extra work in a few words, e.g. \"Replace rotted subfloor under tub\""),
        amount: prop("number", "Price to the customer for it, all-in, in dollars (negative for a credit). Omit if they did not say."),
        note: prop("string", "More detail for the customer, if they gave any"),
        hours: prop("number", "Extra crew hours it adds, if they said (office only, the customer never sees it)"),
        materials: prop("number", "Extra materials cost, if they said (office only)"),
      },
    },
  },
];

export const isOwnTool = (name: string): boolean => GRIZZ_OWN_TOOLS.some((t) => t.name === name);

// ── Periods ─────────────────────────────────────────────────────────────────

const shift = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** First day of a period that ends today. Weeks start Monday (as business_summary's do). */
export function periodStart(period: unknown, today: string): { period: ProfitPeriod; from: string } {
  const p: ProfitPeriod = (PROFIT_PERIODS as readonly string[]).includes(period as string) ? (period as ProfitPeriod) : "this_month";
  if (p === "this_year") return { period: p, from: `${today.slice(0, 4)}-01-01` };
  if (p === "last_30_days") return { period: p, from: shift(today, -29) };
  if (p === "this_week") {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = Sunday
    return { period: p, from: shift(today, -((dow + 6) % 7)) };
  }
  return { period: p, from: `${today.slice(0, 8)}01` };
}

const cents = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const money = cents;

// ── Who is on the clock ─────────────────────────────────────────────────────

export interface ClockRow { user_id?: string | null; user_name?: string | null; job?: string | null; job_id?: string | null; start_time?: string | null; end_time?: string | null; hours?: number | null }

/** A shift open longer than this is probably a forgotten clock-out. */
export const LONG_SHIFT_HOURS = 16;

/**
 * `open` = shifts with a start and no end. `today` = finished hours per person
 * for shifts that STARTED on the business's today (`isToday` decides).
 */
export function clockRollup(rows: ClockRow[], nowMs: number, isToday: (startIso: string) => boolean) {
  const who = (r: ClockRow) => (r.user_name || "").trim() || "Someone";
  const open = rows
    .filter((r) => r.start_time && !r.end_time && Number.isFinite(Date.parse(r.start_time)))
    .map((r) => {
      const hrs = Math.max(0, (nowMs - Date.parse(r.start_time as string)) / 3_600_000);
      return { name: who(r), job: (r.job || "").trim(), job_id: r.job_id || null, since: r.start_time as string, hours_so_far: Math.round(hrs * 10) / 10, probably_forgot_to_clock_out: hrs > LONG_SHIFT_HOURS };
    })
    .sort((a, b) => a.since.localeCompare(b.since));
  const done = new Map<string, number>();
  for (const r of rows) {
    if (!r.start_time || !r.end_time || !isToday(r.start_time)) continue;
    done.set(who(r), (done.get(who(r)) || 0) + (Number(r.hours) || 0));
  }
  const finished_today = [...done.entries()].map(([name, hours]) => ({ name, hours: cents(hours) })).sort((a, b) => a.name.localeCompare(b.name));
  return { open, finished_today };
}

// ── Payroll due ─────────────────────────────────────────────────────────────

export interface PayPerson { id: string; name?: string | null; rate?: number | null; status?: string | null }

/** Each person's next check by the app's own rule (pay.unpaidFor); people with nothing unpaid are left out. */
export function payrollRollup(people: PayPerson[], entries: TimeEntry[]) {
  // An open shift has no hours yet; it isn't owed until it is closed.
  const closed = entries.filter((e) => !!e.end_time);
  const list = people
    .filter((p) => p.status !== "pending")
    .map((p) => {
      const u = unpaidFor(p, closed);
      return { name: (p.name || "").trim() || "Someone", unpaid_hours: cents(u.hours), pay: u.pay, pay_rate_set: u.rateSet };
    })
    .filter((x) => x.unpaid_hours > 0)
    .sort((a, b) => b.pay - a.pay || a.name.localeCompare(b.name));
  return {
    people: list,
    total_due: cents(list.reduce((s, x) => s + x.pay, 0)),
    total_hours: cents(list.reduce((s, x) => s + x.unpaid_hours, 0)),
    missing_pay_rate: list.filter((x) => !x.pay_rate_set).map((x) => x.name),
  };
}

// ── Move a visit ────────────────────────────────────────────────────────────

export interface MoveInput { jobId: string; from: string; to: string; time: string | null; crew: string[] | null }

/** `time` / `crew` null = keep what the visit has. An unknown crew name is an error, never a silent drop. */
export function checkMove(a: Record<string, unknown>, knownCrew: string[]): Checked<MoveInput> {
  if (!isUuid(a.job_id)) return { ok: false, error: "job_id must be a job id" };
  if (!isYmd(a.from_date) || !isYmd(a.to_date)) return { ok: false, error: "from_date and to_date must be YYYY-MM-DD" };
  if (a.from_date === a.to_date) return { ok: false, error: "from_date and to_date are the same day; to change the time or crew on that day use schedule_job" };
  let time: string | null = null;
  if (a.time != null && a.time !== "") {
    time = cleanTime(a.time);
    if (!time) return { ok: false, error: "time must look like 09:00 or 2:30 pm" };
  }
  let crew: string[] | null = null;
  if (Array.isArray(a.crew) && a.crew.length) {
    const byKey = new Map(knownCrew.map((n) => [n.trim().toLowerCase(), n]));
    crew = [];
    for (const raw of a.crew) {
      const hit = byKey.get(typeof raw === "string" ? raw.trim().toLowerCase() : "");
      if (!hit) return { ok: false, error: `unknown crew member: ${String(raw).slice(0, 60)}` };
      if (!crew.includes(hit)) crew.push(hit);
    }
  }
  return { ok: true, value: { jobId: a.job_id, from: a.from_date, to: a.to_date, time, crew } };
}

/** The visit's note after the move: its own time / crew / text, with only the given parts replaced. */
export function movedNote(oldNote: string | null | undefined, m: { time: string | null; crew: string[] | null }): string {
  return scheduleNote({
    time: m.time ?? cleanTime(parseSchedTime(oldNote)),
    crew: m.crew ?? parseSchedCrew(oldNote),
    note: stripNoteParts(oldNote),
  });
}

/** A multi-day visit keeps its length: the end day moves by the same number of days. */
export function movedEnd(from: string, to: string, end: string | null | undefined): string | null {
  if (!end || !isYmd(end) || end <= from) return null;
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  return shift(end, days);
}

// ── Add a lead ──────────────────────────────────────────────────────────────

export interface NewLead { name: string; description: string; phone: string; email: string; street: string; city: string; state: string; zip: string }

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

export function checkLead(a: Record<string, unknown>): Checked<NewLead> {
  const name = clip(a.customer_name, 120);
  if (name.length < 2) return { ok: false, error: "customer_name is needed (ask who the customer is)" };
  const description = typeof a.description === "string" ? a.description.trim().slice(0, 4000) : "";
  if (description.length < 3) return { ok: false, error: "description is needed (ask what they need done)" };
  const digits = clip(a.phone, 40).replace(/\D/g, "");
  if (digits && (digits.length < 10 || digits.length > 11)) return { ok: false, error: "that phone number doesn't look complete; ask for it again or leave it out" };
  const phone = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  const email = clip(a.email, 200).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "that email doesn't look right; ask for it again or leave it out" };
  return { ok: true, value: { name, description, phone, email, street: clip(a.street, 200), city: clip(a.city, 100), state: clip(a.state, 40), zip: clip(a.zip, 20) } };
}

// ── Job budget ──────────────────────────────────────────────────────────────

const pct = (ratio: number) => Math.round(ratio * 100);

/** One job's margin in the words Grizz reads. "close" = 80% or more used, or
 *  heading over at this pace; "over" = past the quote. */
export function budgetRow(job: { id: string; customer: string; address: string; status: string }, m: JobMargin) {
  const state = m.state === "over" ? "over" : m.state === "warn" ? "close" : m.state === "ok" ? "on_track" : "nothing_quoted_to_compare";
  return {
    job_id: job.id, customer: job.customer, address: job.address, status: job.status, state,
    ...(m.hours.state !== "none" ? {
      hours_quoted: m.hours.quoted, hours_used: m.hours.actual, hours_percent_used: pct(m.hours.ratio),
      hours_left: cents(Math.max(0, m.hours.quoted - m.hours.actual)),
      ...(m.hours.actual > m.hours.quoted ? { hours_over: cents(m.hours.actual - m.hours.quoted) } : {}),
    } : { hours_used: m.hours.actual }),
    ...(m.projectedHrs != null ? { hours_heading_for_at_this_pace: m.projectedHrs, tasks_done: `${m.tasksDone} of ${m.tasksTotal}` } : {}),
    ...(m.pace ? { why_close: "under 80% of the hours used, but the tasks ticked off so far put it on pace to go over" } : {}),
    ...(m.openHrs > 0 ? { someone_on_the_clock_now: true } : {}),
    ...(m.materials.state !== "none"
      ? { materials_quoted: m.materials.quoted, materials_spent: m.materials.actual, materials_percent_used: pct(m.materials.ratio) }
      : (m.materials.actual > 0 ? { materials_spent: m.materials.actual } : {})),
    ...(m.profit != null ? { price: cents(m.price), labor_cost_so_far: cents(m.laborCost), profit_so_far: cents(m.profit) } : {}),
    ...(m.unratedHrs > 0 ? { hours_by_people_with_no_pay_rate: cents(m.unratedHrs) } : {}),
  };
}

const BUDGET_RANK: Record<string, number> = { over: 0, close: 1, on_track: 2, nothing_quoted_to_compare: 3 };

/** The jobs worth a look (over, then close; the most-used first) and the counts. */
export function budgetList<T extends { state: string; hours_percent_used?: number; materials_percent_used?: number }>(rows: T[], max = 15) {
  const worst = (r: T) => Math.max(r.hours_percent_used || 0, r.materials_percent_used || 0);
  const flagged = rows.filter((r) => r.state === "over" || r.state === "close")
    .sort((a, b) => BUDGET_RANK[a.state] - BUDGET_RANK[b.state] || worst(b) - worst(a));
  return {
    jobs_being_worked: rows.length,
    over: rows.filter((r) => r.state === "over").length,
    close: rows.filter((r) => r.state === "close").length,
    on_track: rows.filter((r) => r.state === "on_track").length,
    nothing_quoted_to_compare: rows.filter((r) => r.state === "nothing_quoted_to_compare").length,
    jobs: flagged.slice(0, max),
    ...(flagged.length > max ? { more_not_shown: flagged.length - max } : {}),
  };
}

// ── Change order ────────────────────────────────────────────────────────────

export interface NewChangeOrder { jobId: string; title: string; note: string; amount: number; hours: number; materials: number }

export function checkChangeOrder(a: Record<string, unknown>): Checked<NewChangeOrder> {
  if (!isUuid(a.job_id)) return { ok: false, error: "job_id must be a job id" };
  for (const k of ["amount", "hours", "materials"] as const) {
    if (a[k] != null && a[k] !== "" && !Number.isFinite(Number(a[k]))) return { ok: false, error: `${k} must be a number` };
  }
  const c = cleanCoInput({ title: a.title, note: a.note, amount: a.amount, hours: a.hours, materials: a.materials });
  if (!c.ok) return { ok: false, error: c.error };
  return { ok: true, value: { jobId: a.job_id, ...c.value } };
}

/** Why a job can't take a change order (null = it can). */
export function changeOrderRefused(job: { status?: string | null; archived?: boolean | null }): string | null {
  if (job.archived) return "job is archived; restore it in Creed first";
  if (canChangeOrder(job.status)) return null;
  return job.status === "paid"
    ? "this job is already paid; a change order can't be added to it"
    : "a change order is for a job whose quote is already approved; this one isn't yet, so change the quote itself instead";
}
