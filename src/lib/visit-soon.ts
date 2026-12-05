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
 *  - How long before is the business's choice (`organizations.crew_remind_min`,
 *    Operations -> Settings -> Crew reminders): 15 / 30 / 45 / 60 minutes, or
 *    0 = off. Not set = 30 (`leadMinutes`).
 *  - The cron runs every 10 minutes, so a visit is picked up when its start is
 *    between (lead - 15) and (lead + 5) minutes away: about `lead` minutes
 *    before, and still sent (late) if one run was missed. The route sends each
 *    person one reminder per visit start (`reminderKey`), however many runs
 *    see it.
 *  - Who: the crew on the visit (the note's 👷 list + the job's requested
 *    tech, as schedule alerts do). A visit with nobody on it goes to the
 *    owners / managers instead, so it is not forgotten.
 *  - Never for an archived or finished job, and never to someone already
 *    clocked in on that job.
 */
import { toMin, type LocalNow } from "./booking";
import { fmtClock, parseSchedCrew, parseSchedTime } from "./day-plan";

export const REMIND_LEAD_MIN = 30;
/** The choices offered in settings (0 = off). */
export const REMIND_CHOICES = [0, 15, 30, 45, 60] as const;

/** The business's lead time in minutes: 0 = reminders off, not set = 30. */
export function leadMinutes(raw: unknown): number {
  if (raw === null || raw === undefined || raw === "") return REMIND_LEAD_MIN;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return REMIND_LEAD_MIN;
  if (n <= 0) return 0;
  return Math.min(120, Math.max(10, n));
}

/** Minutes-until-start that count as "now is the time" for a lead time. */
export function remindWindow(lead: number): { after: number; upTo: number } {
  return { after: Math.max(0, lead - 15), upTo: lead + 5 };
}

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

/** "HH:MM" for a row, or "" when it has no usable start time. The note's
 *  🕐 time wins (like booking.ts visitFromRow): Google sync, Grizz and the
 *  agent retime a visit by rewriting the note only, so start_time can be
 *  stale and the crew were reminded at the old time (2.0 sweep). */
export function visitStart(row: Pick<SoonRow, "start_time" | "note">): string {
  const own = String(row.start_time || "").trim().slice(0, 5);
  const fromNote = parseSchedTime(row.note);
  const t = Number.isFinite(toMin(fromNote)) ? fromNote : own;
  const m = toMin(t);
  return Number.isFinite(m) && m < 24 * 60 ? `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}` : "";
}

/** The visits starting soon, by the business's own clock (`now`). `lead` 0 = off. */
export function visitsStartingSoon<T extends SoonRow>(rows: T[], now: LocalNow, lead: number = REMIND_LEAD_MIN): SoonVisit<T>[] {
  const out: SoonVisit<T>[] = [];
  if (lead <= 0) return out;
  const w = remindWindow(lead);
  for (const row of rows) {
    if (!row.sched_date || row.booking_status === "requested") continue;
    const last = row.end_date && row.end_date > row.sched_date ? row.end_date : row.sched_date;
    if (now.date < row.sched_date || now.date > last) continue;
    const start = visitStart(row);
    if (!start) continue;
    const mins = toMin(start) - now.minutes;
    if (mins > w.after && mins <= w.upTo) out.push({ row, start, mins });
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
