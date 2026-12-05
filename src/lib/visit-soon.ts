/**
 * "Your job starts in 30 minutes" — which visits are about to start, who to
 * tell and what to say. PURE (tested in src/__tests__/visit-soon.test.ts);
 * the cron route /api/notify/visit-soon loads the rows and sends.
 *
 * Rules:
 *  - Only visits WITH a start time (the row's `start_time`, else the note's
 *    🕐). An all-day visit has no "30 minutes before".
 *  - A visit counts on every day it covers (a multi-day visit reminds each
 *    morning at its time). An online booking still waiting for the owner's
 *    yes ("requested") is not a visit yet.
 *  - The cron runs every 10 minutes, so a visit is picked up when its start is
 *    between WINDOW_MIN and WINDOW_MAX minutes away: about 30 minutes before,
 *    and still sent (late) if one run was missed. The route sends each person
 *    one reminder per visit start (`reminderKey`), however many runs see it.
 *  - Who: the crew on the visit (the note's 👷 list + the job's requested
 *    tech, as schedule alerts do). A visit with nobody on it goes to the
 *    owners / managers instead, so it is not forgotten.
 *  - Never for an archived or finished job, and never to someone already
 *    clocked in on that job.
 */
import { toMin, type LocalNow } from "./booking";
import { fmtClock, parseSchedCrew, parseSchedTime } from "./day-plan";

export const REMIND_LEAD_MIN = 30;
export const WINDOW_MIN = 15;
export const WINDOW_MAX = 35;

export interface SoonRow {
  id: string | number;
  sched_date: string;
  end_date?: string | null;
  job?: string | null;
  job_id?: string | null;
  note?: string | null;
  start_time?: string | null;
  booking_status?: string | null;
}

export interface SoonVisit<T extends SoonRow = SoonRow> {
  row: T;
  /** "HH:MM", 24 h. */
  start: string;
  /** Minutes until it starts. */
  mins: number;
}

/** "HH:MM" for a row, or "" when it has no usable start time. */
export function visitStart(row: Pick<SoonRow, "start_time" | "note">): string {
  const own = String(row.start_time || "").trim().slice(0, 5);
  const t = Number.isFinite(toMin(own)) ? own : parseSchedTime(row.note);
  const m = toMin(t);
  return Number.isFinite(m) && m < 24 * 60 ? `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}` : "";
}

/** The visits starting soon, by the business's own clock (`now`). */
export function visitsStartingSoon<T extends SoonRow>(rows: T[], now: LocalNow): SoonVisit<T>[] {
  const out: SoonVisit<T>[] = [];
  for (const row of rows) {
    if (!row.sched_date || row.booking_status === "requested") continue;
    const last = row.end_date && row.end_date > row.sched_date ? row.end_date : row.sched_date;
    if (now.date < row.sched_date || now.date > last) continue;
    const start = visitStart(row);
    if (!start) continue;
    const mins = toMin(start) - now.minutes;
    if (mins > WINDOW_MIN && mins <= WINDOW_MAX) out.push({ row, start, mins });
  }
  return out.sort((a, b) => a.mins - b.mins);
}

const DONE = ["complete", "invoiced", "paid"];

/** A job no one needs reminding about (null job = a visit with no job: remind). */
export const jobIsOver = (job: { status?: string | null; archived?: boolean | null } | null | undefined): boolean =>
  !!job && (!!job.archived || DONE.includes(String(job.status || "")));

/** Crew names on the visit: the note's 👷 list + the job's requested tech. */
export function visitCrew(row: Pick<SoonRow, "note">, requestedTech?: string | null): string[] {
  const crew = parseSchedCrew(row.note);
  const rt = (requestedTech || "").trim();
  if (rt && !crew.some((c) => c.toLowerCase() === rt.toLowerCase())) crew.push(rt);
  return crew;
}

/** What the reminder says. The start time is in the title (not "in 30
 *  minutes"), so it still reads right if it arrives a little late. */
export function reminderText(v: Pick<SoonVisit, "start">, where: { address?: string | null; customer?: string | null }): { title: string; body: string } {
  const address = String(where.address || "").trim().slice(0, 120);
  const customer = String(where.customer || "").trim().slice(0, 80);
  return {
    title: `Job starts at ${fmtClock(v.start)}`,
    body: [address, customer].filter(Boolean).join(" · ") || "Open your schedule to see where.",
  };
}

/** One reminder per person per visit start: runs that see the same visit
 *  again (or a retry) find this key already sent. */
export const reminderKey = (userId: string, text: { title: string; body: string }): string => `${userId}|${text.title}|${text.body}`;
