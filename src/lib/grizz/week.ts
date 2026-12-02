/**
 * Ask Grizz — "plan the week" (the Dispatch Assistant's route planner, asked
 * for in the chat). PURE rules; the planner itself is lib/route-plan +
 * lib/dispatch-week, the same engine and glue the Dispatch screen uses.
 *
 * How it runs: the model asks for `plan_week` with only the choices the
 * person made (which week, days, who's working, hours…). The PHONE builds the
 * plan from what it already holds (lib/grizz/week-client.ts, the same way the
 * Dispatch screen does, with the phone's saved address locations), shows the
 * whole week on one card, and writes it only after Confirm, through the same
 * write path as the Dispatch screen's "Apply plan". The server never runs it.
 *
 *  - resolveWeek:   their choices → week, days, crew, hours (defaults = the
 *                   Dispatch screen's own saved settings).
 *  - planGrid:      a finished plan → what the card shows (day → tech → stops).
 *  - planStillFits: is the calendar still what the plan was made from?
 *  - weekResult:    what Grizz is told afterwards.
 */
import { addDaysYmd, isJobScheduled } from "../day-plan";
import { formatClock } from "../mileage-days";
import { hhmmToMin, roundQuarter, type PlannedStop, type WeekPlan } from "../route-plan";
import { poolKey, type BookedVisit, type Crew, type PoolJob, type SchedulePatch, type SchedulePost } from "../dispatch-week";
import { cleanTime, isUuid, isYmd, type Checked } from "../agent/plan";
import type { Job, ScheduleEntry } from "../types";

export const WEEK_TOOL = "plan_week";
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** Today can still be booked until 2 PM (Schedule's and Dispatch's rule). */
export const SAME_DAY_CUTOFF_HOUR = 14;

/** Monday of the week holding `ymd`. */
export function mondayOf(ymd: string): string {
  const dow = new Date(`${ymd}T12:00:00`).getDay();
  return addDaysYmd(ymd, dow === 0 ? -6 : 1 - dow);
}

/** "08:00", "5:00 pm", and also a bare "6 pm" → HH:MM ("" = not a time). */
const dayTime = (v: unknown): string =>
  cleanTime(v) || (typeof v === "string" ? cleanTime(v.trim().replace(/^(\d{1,2})\s*([ap])/i, "$1:00 $2")) : "");

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Is the request well-formed? (Who is on the crew is checked on the phone.) */
export function weekInputError(input: unknown): string | null {
  const a = isObj(input) ? input : {};
  if (a.week != null && a.week !== "this" && a.week !== "next" && !isYmd(a.week)) return "week must be \"this\", \"next\" or a date in that week (YYYY-MM-DD).";
  if (a.days != null && (!Array.isArray(a.days) || !a.days.length || !a.days.every((d) => (WEEKDAYS as readonly string[]).includes(String(d).toLowerCase().slice(0, 3))))) return "days must be a list of mon, tue, wed, thu, fri, sat.";
  if (a.crew != null && (!Array.isArray(a.crew) || !a.crew.every((c) => typeof c === "string" && c.trim()))) return "crew must be a list of names.";
  for (const k of ["start_time", "end_time"]) if (a[k] != null && a[k] !== "" && !dayTime(a[k])) return `${k} must look like 08:00 or 5:00 pm.`;
  if (a.leave_out_job_ids != null && (!Array.isArray(a.leave_out_job_ids) || !a.leave_out_job_ids.every(isUuid))) return "leave_out_job_ids must be job ids.";
  return null;
}

export interface WeekChoice {
  weekStart: string;
  days: string[];
  crew: Crew[];
  startHHMM: string;
  endHHMM: string;
  includeQuoted: boolean;
  replan: boolean;
  leaveOut: string[];
  /** They didn't say which week and this one has no days left: next week. */
  rolled: boolean;
}

export function resolveWeek(input: unknown, env: {
  today: string;
  hourNow: number;
  people: { id: string; name: string }[];
  /** The Dispatch screen's own saved settings on this phone. */
  saved?: { crewOff?: string[]; start?: string; end?: string };
}): Checked<WeekChoice> {
  const bad = weekInputError(input);
  if (bad) return { ok: false, error: bad };
  const a = isObj(input) ? input : {};
  const saved = env.saved || {};

  const first = env.hourNow >= SAME_DAY_CUTOFF_HOUR ? addDaysYmd(env.today, 1) : env.today;
  const picked: number[] = Array.isArray(a.days)
    ? [...new Set(a.days.map((d) => WEEKDAYS.indexOf(String(d).toLowerCase().slice(0, 3) as Weekday)))].sort((x, y) => x - y)
    : [0, 1, 2, 3, 4];
  const daysOf = (monday: string) => picked.map((i) => addDaysYmd(monday, i)).filter((d) => d >= first);
  let weekStart = mondayOf(a.week === "next" ? addDaysYmd(env.today, 7) : isYmd(a.week) ? a.week : env.today);
  let days = daysOf(weekStart);
  let rolled = false;
  if (!days.length) {
    if (a.week != null) return { ok: false, error: "None of those days are still ahead in that week. Ask which week they mean." };
    weekStart = addDaysYmd(weekStart, 7);
    days = daysOf(weekStart);
    rolled = true;
  }

  let crew: Crew[];
  if (Array.isArray(a.crew) && a.crew.length) {
    crew = [];
    for (const raw of a.crew as string[]) {
      const want = raw.trim().toLowerCase();
      const exact = env.people.filter((p) => p.name.trim().toLowerCase() === want);
      const byFirst = env.people.filter((p) => p.name.trim().toLowerCase().split(/\s+/)[0] === want);
      const hit = exact.length === 1 ? exact[0] : byFirst.length === 1 ? byFirst[0] : null;
      if (!hit) return { ok: false, error: `No one on the team is called "${raw.trim().slice(0, 60)}". The team: ${env.people.map((p) => p.name).join(", ") || "nobody yet"}.` };
      if (!crew.some((c) => c.id === hit.id)) crew.push({ id: hit.id, name: hit.name });
    }
  } else {
    const off = new Set(saved.crewOff || []);
    crew = env.people.filter((p) => !off.has(p.id)).map((p) => ({ id: p.id, name: p.name }));
  }
  if (!crew.length) return { ok: false, error: "There is nobody to plan for. Ask who is working that week." };

  const startHHMM = dayTime(a.start_time) || dayTime(saved.start) || "08:00";
  const endHHMM = dayTime(a.end_time) || dayTime(saved.end) || "17:00";
  if ((hhmmToMin(endHHMM) ?? 0) - (hhmmToMin(startHHMM) ?? 0) < 60) return { ok: false, error: "The working day must be at least an hour long. Ask for the hours." };

  return {
    ok: true,
    value: {
      weekStart, days, crew, startHHMM, endHHMM, rolled,
      includeQuoted: a.include_quotes === true,
      replan: a.replan_booked === true,
      leaveOut: Array.isArray(a.leave_out_job_ids) ? (a.leave_out_job_ids as string[]) : [],
    },
  };
}

// ── The plan, as the card shows it ──────────────────────────────────────────

export interface GridStop { time: string; address: string; customer: string; isNew: boolean; with: string[]; part?: string }
export interface GridTech { name: string; stops: GridStop[]; miles: number }
export interface GridDay { day: string; techs: GridTech[] }
export interface WeekGrid {
  from: string;
  to: string;
  hours: string;
  crew: string[];
  days: GridDay[];
  newJobs: number;
  moved: number;
  retimed: number;
  miles: number;
  savedMiles: number;
  unplaced: { label: string; reason: string }[];
  noLocation: string[];
  shortCrew: { label: string; wanted: number; got: number; days: number }[];
}

/** A stop's start as the calendar will get it: a promised time as it is,
 *  else the quarter hour the write rounds to. */
const stopClock = (s: PlannedStop) => formatClock(s.fixedMin != null ? s.startMin : roundQuarter(s.startMin));

export function planGrid({ plan, choice, booked, pool, jobs, noLocation, posts, patches }: {
  plan: WeekPlan;
  choice: WeekChoice;
  booked: BookedVisit[];
  pool: PoolJob[];
  jobs: Pick<Job, "id" | "client">[];
  noLocation: string[];
  posts: SchedulePost[];
  patches: SchedulePatch[];
}): WeekGrid {
  const nameOf = (id: string) => choice.crew.find((c) => c.id === id)?.name || "";
  const customer = (jobId?: string) => (jobId ? jobs.find((j) => j.id === jobId)?.client || "" : "");
  const label = (key: string) => (key.startsWith("job:")
    ? pool.find((p) => poolKey(p.job.id) === key)?.job.property
    : booked.find((b) => b.key === key)?.entry.job) || "a job";
  const days: GridDay[] = [];
  for (const day of choice.days) {
    const techs = plan.routes.filter((r) => r.day === day).map((r) => ({
      name: nameOf(r.techId),
      miles: Math.round(r.miles),
      stops: r.stops.map((s) => ({
        time: stopClock(s),
        address: s.address,
        customer: customer(s.jobId),
        isNew: s.isNew,
        with: (s.crew || []).filter((id) => id !== r.techId).map(nameOf).filter(Boolean),
        ...(s.part ? { part: `${s.part.n}/${s.part.of}` } : {}),
      })),
    }));
    if (techs.length) days.push({ day, techs });
  }
  return {
    from: choice.days[0],
    to: choice.days[choice.days.length - 1],
    hours: `${formatClock(hhmmToMin(choice.startHHMM) ?? 480)} to ${formatClock(hhmmToMin(choice.endHHMM) ?? 1020)}`,
    crew: choice.crew.map((c) => c.name),
    days,
    newJobs: posts.length,
    moved: patches.filter((p) => p.moved).length,
    retimed: patches.filter((p) => !p.moved).length,
    miles: Math.round(plan.miles),
    savedMiles: Math.round(plan.savedMiles),
    unplaced: plan.unplaced.map((u) => ({ label: label(u.key), reason: u.reason })),
    noLocation: noLocation.map(label),
    shortCrew: plan.shortCrew.map((s) => ({ label: label(s.key), wanted: s.wanted, got: s.got, days: s.days })),
  };
}

/**
 * Is the calendar still what the plan was made from? Checked at the tap on
 * Confirm: a job that got booked meanwhile, or a visit someone moved or
 * re-noted, means the card no longer shows what would be written.
 */
export function planStillFits({ posts, patches, booked }: { posts: SchedulePost[]; patches: SchedulePatch[]; booked: BookedVisit[] }, now: { jobs: Job[]; schedule: ScheduleEntry[] }): boolean {
  for (const p of posts) {
    const job = now.jobs.find((j) => j.id === p.jobId);
    if (!job || job.archived || isJobScheduled(job, now.schedule)) return false;
  }
  for (const p of patches) {
    const was = booked.find((b) => b.entry.id === p.entryId)?.entry;
    const is = now.schedule.find((e) => e.id === p.entryId);
    if (!was || !is || is.sched_date !== was.sched_date || (is.note || "") !== (was.note || "")) return false;
  }
  return true;
}

/** What Grizz is told once the plan is on the calendar (kept short). */
export function weekResult(grid: WeekGrid, wrote: { done: number; failed: number }): Record<string, unknown> {
  return {
    applied: wrote.done > 0,
    days: `${grid.from} to ${grid.to}`,
    new_jobs_booked: grid.newJobs,
    booked_visits_moved: grid.moved,
    booked_visits_given_a_time_or_crew: grid.retimed,
    writes_that_failed: wrote.failed,
    routes: grid.days.map((d) => ({ day: d.day, crews: d.techs.map((t) => ({ tech: t.name, stops: t.stops.length, first_stop: t.stops[0]?.time || "", miles: t.miles })) })),
    could_not_fit: grid.unplaced,
    no_map_location: grid.noLocation,
    fewer_people_than_asked: grid.shortCrew,
    where_to_see_it: "[[open:sched:dispatch|the Dispatch tab]] or [[open:sched:week|the week]]",
    note: "The crew were sent their usual schedule alerts. Customers were not contacted.",
  };
}

/** Why there is nothing to put on a card, in words Grizz can pass on. */
export function nothingToPlan(c: { waiting: number; quotedWaiting: number; includeQuoted: boolean; leftOut: number; noLocation: number; unplaced: number }): string {
  if (c.waiting === 0) {
    const quotes = !c.includeQuoted && c.quotedWaiting > 0 ? ` ${c.quotedWaiting} quoted job${c.quotedWaiting === 1 ? " is" : "s are"} not approved yet; they can be included if they ask (include_quotes).` : "";
    return `Nothing to plan: no approved jobs are waiting for a day, and the booked visits already have their times and crew.${quotes}`;
  }
  const why = [
    c.noLocation ? `${c.noLocation} had an address the map couldn't find` : "",
    c.unplaced ? `${c.unplaced} didn't fit in the days and hours given` : "",
    c.leftOut ? `${c.leftOut} were left out` : "",
  ].filter(Boolean).join("; ");
  return `Nothing could be booked from the ${c.waiting} waiting job${c.waiting === 1 ? "" : "s"}${why ? `: ${why}` : ""}. Suggest more days, longer hours or more people, or the Dispatch tab to look closer.`;
}
