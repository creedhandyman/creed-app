/**
 * Drive-time aware scheduling: which day should this job go on so the driving
 * is short? Used by Schedule's booking sheet (day suggestions) and its Week
 * view (driving per day, and waiting jobs that sit near a booked day).
 *
 * Every day is tried with the week route planner (lib/route-plan, through the
 * same dispatch-week glue the Dispatch tab uses), so a day is only offered when
 * the job really fits around what's booked: working hours, promised times, time
 * off, crew. What the job ADDS to that day's driving is the planner's route
 * with it minus the route without it.
 *
 * Every number is an ESTIMATE (straight line × ROAD_FACTOR at city speed, like
 * the rest of the app): no traffic, no road map. Screens must say so.
 *
 * PURE (no store, React or fetch): src/__tests__/drive-days.test.ts.
 */
import type { Job, ScheduleEntry, TimeOffRequest } from "./types";
import { DEFAULT_JOB_MIN, etaBetween, poolKey, quotePlanning, spanDays, toPlanInput, type BookedVisit, type Crew } from "./dispatch-week";
import { addDaysYmd, entryJob } from "./day-plan";
import { driveMinutes, haversineMiles } from "./geo";
import { estimateDays, planningCrew } from "./job-duration";
import { minToHhmm, planWeek, type LatLng, type PlanInput, type PlanOptions, type WeekPlan } from "./route-plan";
import { DEFAULT_WORK_DAYS } from "./work-days";

/** How far ahead the booking sheet looks. */
export const LOOKAHEAD_DAYS = 14;
/** A booked stop within this many minutes counts as "nearby". */
export const NEAR_MIN = 15;
/** Grouping has to save at least this much driving over its own trip. */
const MIN_SAVING = 5;
/** Later days have to earn it: minutes of driving a day's wait is worth. */
const WAIT_COST = 2;
/** An address that lands farther than this from the shop is a wrong match
 *  (same street name in another state), not a job site. */
export const TOO_FAR_MI = 150;

type Coords = (address: string) => LatLng | null | undefined;

const samePlace = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const weekday = (ymd: string) => new Date(ymd + "T12:00:00Z").getUTCDay();

/** Drop points that can't be a job site for this business. */
export function plausible(pt: LatLng | null | undefined, base: LatLng | null): LatLng | null {
  if (!pt) return null;
  return base && haversineMiles(base.lat, base.lng, pt.lat, pt.lng) > TOO_FAR_MI ? null : pt;
}

// ── The job being booked ─────────────────────────────────────────────

export interface Target {
  address: string;
  job?: Job;
  /** On-site minutes, all crew together. */
  totalMin: number;
  /** No hours on the quote: totalMin is a guess. */
  guessed: boolean;
  crew: number;
  /** Working days it takes. */
  days: number;
  leadId?: string;
  /** Start time already promised (minutes after midnight). */
  fixedMin?: number;
}

/**
 * What booking (or moving) this visit takes. Hours a job already has on other
 * calendar days are taken off, so a second visit isn't planned as the whole
 * job again.
 */
export function targetFor({ address, job, edit, schedule, jobs, crew, picked, fixedMin, wantDays }: {
  address: string;
  job?: Job;
  /** The visit being moved, when it's not a new one. */
  edit?: ScheduleEntry | null;
  schedule: ScheduleEntry[];
  jobs: Job[];
  /** Everyone who could go. */
  crew: Crew[];
  /** How many people are picked for it (0 = nobody yet). */
  picked: number;
  fixedMin?: number;
  /** Days chosen on the sheet (a start and an end): beats the estimate. */
  wantDays?: number;
}): Target {
  const others = job
    ? schedule.filter((e) => e.id !== edit?.id && entryJob(e, jobs)?.id === job.id).reduce((n, e) => n + spanDays(e), 0)
    : 0;
  const hrs = job?.total_hrs || 0;
  const span = edit ? spanDays(edit) : 0;
  const q = job ? quotePlanning(job) : { crewSize: null, estDays: null };
  const whole = hrs > 0 ? hrs * 60 : DEFAULT_JOB_MIN;
  const mine = span || (others ? 1 : 0); // calendar days this visit covers; 0 = the whole job
  const totalMin = Math.max(15, Math.round(mine ? (whole * mine) / (others + mine) : whole));
  const people = picked || Math.min(q.crewSize ?? planningCrew(totalMin / 60, null), Math.max(1, crew.length));
  const lead = job?.requested_tech ? crew.find((c) => samePlace(c.name, job.requested_tech!))?.id : undefined;
  return {
    address, job, totalMin, guessed: !(hrs > 0), crew: Math.max(1, people),
    // A moved visit keeps its length; a new one takes what the quote says.
    days: wantDays || span || (mine ? 1 : Math.max(1, estimateDays(totalMin / 60, people, q.estDays))),
    leadId: lead,
    fixedMin,
  };
}

// ── Trying days ──────────────────────────────────────────────────────

export interface DayFit {
  day: string;
  /** Last day, for a job that takes more than one. */
  end?: string;
  fits: boolean;
  /** Estimated driving the job adds that day, minutes (over all its days). */
  addMin: number;
  /** Estimated driving if it had a trip of its own, shop and back. Null when
   *  the shop isn't on the map. */
  ownMin: number | null;
  /** Closest booked stop on those days. */
  near: { address: string; min: number } | null;
  /** Start the planner would give it, "HH:MM". */
  time: string;
  /** Who'd go. */
  techIds: string[];
  /** Shares a trip with nearby booked work (what gets suggested). */
  grouped: boolean;
  /** Another visit of this same job is already on one of those days. */
  own: boolean;
}

export interface Tryout {
  target: Target;
  pt: LatLng;
  /** Booked visits (dispatch-week collectWeek), WITHOUT the one being moved. */
  booked: BookedVisit[];
  coords: Coords;
  base: LatLng | null;
  crew: Crew[];
  timeOff: TimeOffRequest[];
  /** Today can't start before now. */
  startMinByDay?: Record<string, number>;
  opts?: Partial<PlanOptions>;
  workDays?: readonly number[];
  /** `crew` is only the people picked, not the whole team: a visit nobody is
   *  on yet isn't theirs, so it doesn't fill their day. */
  partOfTeam?: boolean;
}

const KEY = poolKey("target");

/** Tries days for one job. Keep it for the job: a day's "without it" plan is
 *  worked out once. */
export function dayTrier(p: Tryout): (day: string) => DayFit {
  const workDays = p.workDays ?? DEFAULT_WORK_DAYS;
  const before = new Map<string, { input: PlanInput; plan: WeekPlan }>();
  const located = (a: string) => plausible(p.coords(a), p.base);
  const dayBase = (day: string) => {
    let b = before.get(day);
    if (!b) {
      // A stop that's not on the map still fills the day, so it takes up its
      // time at the shop (or next to this job) instead of being left out.
      const { input } = toPlanInput({
        pool: [], booked: p.booked.filter((v) => v.day === day && !(p.partOfTeam && !v.techIds.length)), coords: (a) => located(a) ?? p.base ?? p.pt,
        days: [day], crew: p.crew, replanBooked: false, leaveOut: [], base: p.base, timeOff: p.timeOff,
        startMinByDay: p.startMinByDay, opts: p.opts,
      });
      b = { input, plan: planWeek(input) };
      before.set(day, b);
    }
    return b;
  };

  return (first: string): DayFit => {
    const days = [first];
    // A job of several days is saved as working days only (work-days.ts), so
    // one that starts on a Saturday really starts on Monday.
    while (p.target.days > 1 && !workDays.includes(weekday(days[0]))) days[0] = addDaysYmd(days[0], 1);
    while (days.length < p.target.days) {
      let d = addDaysYmd(days[days.length - 1], 1);
      while (!workDays.includes(weekday(d))) d = addDaysYmd(d, 1);
      days.push(d);
    }
    let fits = true;
    let miles = 0;
    let trips = 0;
    let near: DayFit["near"] = null;
    let own = false;
    let time = "";
    let techIds: string[] = [];
    for (const day of days) {
      for (const v of p.booked) {
        if (v.day !== day) continue;
        // Its own other visit isn't "nearby work": suggesting that day would
        // book the job twice.
        if (p.target.job ? v.job?.id === p.target.job.id : !v.job && samePlace(v.entry.job, p.target.address)) { own = true; continue; }
        if (v.external) continue;
        const at = located(v.entry.job);
        if (!at) continue;
        const min = samePlace(v.entry.job, p.target.address) ? 0 : etaBetween(p.pt, at).min;
        if (!near || min < near.min) near = { address: v.entry.job, min };
      }
      const b = dayBase(day);
      const after = planWeek({
        ...b.input,
        flex: [...b.input.flex, {
          key: KEY, address: p.target.address, pt: p.pt, totalMin: p.target.totalMin / days.length,
          crew: p.target.crew, leadId: p.target.leadId, isNew: true, phase: 0,
          fixedMin: p.target.fixedMin,
        }],
      });
      const mine = after.routes.filter((r) => r.stops.some((s) => s.key === KEY));
      if (!mine.length || after.shortCrew.some((s) => s.key === KEY)) { fits = false; continue; }
      miles += Math.max(0, after.miles - b.plan.miles);
      trips += mine.length;
      if (!techIds.length) {
        techIds = mine.map((r) => r.techId);
        const start = Math.max(...mine.map((r) => r.stops.find((s) => s.key === KEY)!.startMin));
        time = minToHhmm(Math.ceil(start / 15 - 0.01) * 15);
      }
    }
    const addMin = fits ? minutes(miles) : 0;
    const aloneMiles = p.base ? etaBetween(p.base, p.pt).miles * 2 * (trips || p.target.crew * days.length) : null;
    const ownMin = aloneMiles === null ? null : minutes(aloneMiles);
    return {
      day: days[0], end: days.length > 1 ? days[days.length - 1] : undefined,
      fits, addMin, ownMin, near, time, techIds, own,
      grouped: fits && !own && !!near && near.min <= NEAR_MIN && (ownMin === null || near.min === 0 || ownMin - addMin >= MIN_SAVING),
    };
  };
}

/** driveMinutes, but no driving is 0 minutes rather than 1. */
const minutes = (miles: number) => (miles < 0.05 ? 0 : driveMinutes(miles));

/** The days worth trying: working days from `today` on, plus any weekend day
 *  that already has a visit on it (they're out that day anyway). */
export function daysToTry(today: string, booked: { day: string }[], n = LOOKAHEAD_DAYS, workDays: readonly number[] = DEFAULT_WORK_DAYS): string[] {
  const busy = new Set(booked.map((b) => b.day));
  return Array.from({ length: n }, (_, i) => addDaysYmd(today, i)).filter((d) => workDays.includes(weekday(d)) || busy.has(d));
}

/**
 * The days to suggest, best first (at most `max`). A one-day job: days that
 * share a trip with nearby booked work. A job of several days can't share a
 * day, so it gets the first stretches it fits in.
 */
export function suggestDays(tryDay: (day: string) => DayFit, days: string[], multiDay: boolean, max = 3): DayFit[] {
  if (multiDay) {
    const out: DayFit[] = [];
    for (const d of days) {
      if (out.length >= Math.min(max, 2)) break;
      if (out.length && d <= (out[out.length - 1].end ?? out[out.length - 1].day)) continue;
      const f = tryDay(d);
      if (f.fits && !f.own && f.day === d) out.push(f);
    }
    return out;
  }
  const at = new Map(days.map((d, i) => [d, i]));
  const cost = (f: DayFit) => f.addMin + (at.get(f.day) || 0) * WAIT_COST;
  return days.map(tryDay).filter((f) => f.grouped).sort((a, b) => cost(a) - cost(b) || a.day.localeCompare(b.day)).slice(0, max);
}

// ── Week view ────────────────────────────────────────────────────────

export interface DayDrive {
  /** Estimated driving for the day, shop to shop, minutes. */
  min: number;
  miles: number;
  /** Separate trips (people who share no visit that day drive separately). */
  trips: number;
  /** Stops that aren't on the map, so not counted. */
  missing: number;
}

/**
 * Estimated driving for one day as it's booked: timed visits in time order,
 * untimed ones where they add the least. People on the same visit ride
 * together. Null when no stop is on the map, or the only one and no shop is.
 */
export function dayDrive({ stops, coords, base }: {
  stops: { address: string; time: string; crew: string[] }[];
  coords: Coords;
  base: LatLng | null;
}): DayDrive | null {
  const groups: { crew: Set<string>; stops: typeof stops }[] = [];
  for (const s of stops) {
    const mine = groups.filter((g) => (s.crew.length ? s.crew.some((c) => g.crew.has(c)) : g.crew.size === 0));
    const g = { crew: new Set([...s.crew, ...mine.flatMap((m) => [...m.crew])]), stops: [...mine.flatMap((m) => m.stops), s] };
    for (const m of mine) groups.splice(groups.indexOf(m), 1);
    groups.push(g);
  }
  // Visits with nobody on them are the only other crew's when there is one.
  const nobody = groups.find((g) => g.crew.size === 0);
  if (nobody && groups.length === 2) {
    const other = groups.find((g) => g !== nobody)!;
    other.stops.push(...nobody.stops);
    groups.splice(groups.indexOf(nobody), 1);
  }

  let miles = 0;
  let trips = 0;
  let missing = 0;
  for (const g of groups) {
    const at = g.stops.map((s) => ({ time: s.time, pt: plausible(coords(s.address), base) }));
    missing += at.filter((s) => !s.pt).length;
    const known = at.filter((s): s is { time: string; pt: LatLng } => !!s.pt);
    if (!known.length || (!base && known.length < 2)) continue;
    const route = known.filter((s) => s.time).sort((a, b) => a.time.localeCompare(b.time)).map((s) => s.pt);
    const len = (r: LatLng[]) => {
      const path = base ? [base, ...r, base] : r;
      let m = 0;
      for (let i = 1; i < path.length; i++) m += etaBetween(path[i - 1], path[i]).miles;
      return m;
    };
    for (const s of known.filter((x) => !x.time)) {
      let best = 0;
      let bestLen = Infinity;
      for (let i = 0; i <= route.length; i++) {
        const l = len([...route.slice(0, i), s.pt, ...route.slice(i)]);
        if (l < bestLen - 1e-6) { bestLen = l; best = i; }
      }
      route.splice(best, 0, s.pt);
    }
    miles += len(route);
    trips += 1;
  }
  return trips ? { min: minutes(miles), miles: Math.round(miles * 10) / 10, trips, missing } : null;
}

// ── No location: the street-name hint ────────────────────────────────

/** Words that say nothing about where a street is. */
const STREET_FILLER = new Set(["st", "street", "ave", "av", "avenue", "rd", "road", "dr", "drive", "ln", "lane", "ct", "court", "blvd", "boulevard",
  "pl", "place", "cir", "circle", "ter", "terrace", "way", "pkwy", "parkway", "hwy", "highway", "north", "south", "east", "west", "ne", "nw", "se", "sw",
  "apt", "unit", "suite", "ste", "lot", "the"]);
const streetWords = (address: string) => address.split(",")[0].toLowerCase().replace(/[^\w\s]/g, " ").split(/\s+/)
  .filter((w) => w.length > 1 && !/^\d+$/.test(w) && !STREET_FILLER.has(w));

/** The next booked visit on the same street, by name only: what's left when an
 *  address isn't on the map. */
export function sameStreetVisit(address: string, schedule: ScheduleEntry[], today: string, exceptId?: string): { day: string; address: string } | null {
  const mine = streetWords(address);
  if (!mine.length) return null;
  const hit = schedule
    .filter((e) => e.id !== exceptId && !!e.job && !samePlace(e.job, address) && (e.end_date || e.sched_date) >= today)
    .sort((a, b) => a.sched_date.localeCompare(b.sched_date))
    .find((e) => { const w = streetWords(e.job); return mine.every((x) => w.includes(x)) || (w.length > 0 && w.every((x) => mine.includes(x))); });
  return hit ? { day: hit.sched_date > today ? hit.sched_date : today, address: hit.job } : null;
}

