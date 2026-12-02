/**
 * The customer's upcoming visits, for the public /status page.
 *
 * The status page used to show only `job.job_date` under the address. That
 * field is the day the lead/quote was created (QuoteForge, lead intake, the
 * agent all stamp "today"), not the appointment, so a customer whose job was
 * booked for Sat, Dec 5 read "Scheduled · You're on the calendar" next to
 * "2026-11-27" and had no way to see the real day. The schedule table is
 * the source of truth for when the crew comes; this turns its rows into what
 * the customer may see: day(s) and start time only. The note (crew names,
 * internal remarks) never leaves the server.
 *
 * PURE: tested in customer-visits.test.ts.
 */
import { parseSchedTime, fmtClock } from "./day-plan";
import { dayName } from "./schedule-notify";

export interface SchedRowForCustomer {
  sched_date: string;
  end_date?: string | null;
  note?: string | null;
  start_time?: string | null;
  booking_status?: string | null;
}

export interface CustomerVisit {
  date: string;          // YYYY-MM-DD, first day
  end: string | null;    // YYYY-MM-DD, last day of a multi-day visit
  time: string;          // "HH:MM" 24h, or "" when untimed
  requested: boolean;    // online booking not yet confirmed by the owner
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (s?: string | null) => (s || "").slice(0, 10);

/** Visits that haven't ended yet (last day >= today, YYYY-MM-DD in the
 *  business's zone), soonest first. Malformed rows are skipped. */
export function upcomingVisits(rows: SchedRowForCustomer[], today: string, max = 3): CustomerVisit[] {
  const out: CustomerVisit[] = [];
  for (const r of rows || []) {
    const date = ymd(r.sched_date);
    if (!YMD.test(date)) continue;
    const endRaw = ymd(r.end_date);
    const end = YMD.test(endRaw) && endRaw > date ? endRaw : null;
    if ((end || date) < today) continue;
    // The note's 🕐 is what every edit path keeps current (Schedule, Google
    // Calendar sync, the agent's schedule_job); start_time is only written by
    // online bookings and can go stale after a retime, so it's the fallback
    // (same order as BookingRequests).
    const st = (r.start_time || "").match(/^(\d{1,2}):(\d{2})/);
    const time = parseSchedTime(r.note) || (st ? `${st[1].padStart(2, "0")}:${st[2]}` : "");
    out.push({ date, end, time, requested: r.booking_status === "requested" });
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  return out.slice(0, max);
}

/** "Sat, Dec 5 at 9:30 AM" / "Sat, Dec 5 – Mon, Dec 7" / "Sat, Dec 5". */
export function visitText(v: CustomerVisit): string {
  const days = v.end ? `${dayName(v.date)} – ${dayName(v.end)}` : dayName(v.date);
  return v.time ? `${days} at ${fmtClock(v.time)}` : days;
}
