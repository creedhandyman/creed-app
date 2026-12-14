/**
 * Working days for the calendar (2026-12-13).
 *
 * - A multi-day booking covers only WORKING days: saving Mon Dec 7 – Wed Dec 23
 *   writes one schedule row per run of working days (Dec 7-11, 14-18, 21-23),
 *   so the calendar, Google Calendar, reminders and Home never put the job on
 *   a weekend. One row per run (not per day) keeps it to one customer reminder
 *   per run instead of one every evening.
 * - A one-day visit is never moved: a Saturday visit booked on purpose stays.
 * - A range with no working day in it at all (a Sat-Sun job) is kept as given.
 * - Cancelling ONE day of a visit (the calendar's X) removes only that day:
 *   the row shrinks, or splits around the day. The rest of the job's days and
 *   the job itself are untouched.
 *
 * There is no per-business working-days setting yet, so every business works
 * Mon-Fri (DEFAULT_WORK_DAYS). When a setting is added, read it in
 * workDaysFor() only.
 *
 * PURE (tested in src/__tests__/work-days.test.ts).
 */

/** 0 = Sunday … 6 = Saturday. */
export const DEFAULT_WORK_DAYS: readonly number[] = [1, 2, 3, 4, 5];

/** The business's working weekdays. No setting exists yet: Mon-Fri. */
export function workDaysFor(_org?: unknown): readonly number[] {
  return DEFAULT_WORK_DAYS;
}

/** A schedule row's day span: [first, last] (last = first for one day). */
export type Run = [string, string];

const DAY = 86400000;
const toMs = (ymd: string) => Date.parse(ymd + "T12:00:00Z");
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const weekday = (ymd: string) => new Date(toMs(ymd)).getUTCDay();
const next = (ymd: string) => fromMs(toMs(ymd) + DAY);

/** Every calendar day from start to end (inclusive). end ≤ start → [start]. */
export function daysBetween(start: string, end?: string | null): string[] {
  const last = end && end > start ? end : start;
  const out: string[] = [];
  for (let d = start; d <= last && out.length < 1000; d = next(d)) out.push(d);
  return out;
}

/** Group sorted days into runs of consecutive calendar days. */
export function toRuns(days: string[]): Run[] {
  const sorted = [...new Set(days)].sort();
  const runs: Run[] = [];
  for (const d of sorted) {
    const cur = runs[runs.length - 1];
    if (cur && next(cur[1]) === d) cur[1] = d;
    else runs.push([d, d]);
  }
  return runs;
}

/**
 * The rows a booking from start to end should be saved as. One day → that day.
 * A range → one run per stretch of working days; a range with no working day
 * in it is kept whole (booked on a weekend on purpose).
 */
export function workRuns(start: string, end: string | null | undefined, workDays: readonly number[] = DEFAULT_WORK_DAYS): Run[] {
  const all = daysBetween(start, end);
  if (all.length === 1) return [[start, start]];
  const working = all.filter((d) => workDays.includes(weekday(d)));
  return working.length ? toRuns(working) : [[all[0], all[all.length - 1]]];
}

/**
 * Cancel one day of a visit. Returns the runs the row's REMAINING days form:
 * [] = that was its only day (delete the row); otherwise the first run is the
 * row itself (patched) and any others become new rows. A day the row doesn't
 * cover leaves it as it is.
 */
export function cancelDay(row: { sched_date: string; end_date?: string | null }, day: string): Run[] {
  const all = daysBetween(row.sched_date, row.end_date);
  return toRuns(all.filter((d) => d !== day));
}

/** Run → the row's sched_date / end_date (end_date null for one day). */
export const runFields = (r: Run): { sched_date: string; end_date: string | null } =>
  ({ sched_date: r[0], end_date: r[1] > r[0] ? r[1] : null });
