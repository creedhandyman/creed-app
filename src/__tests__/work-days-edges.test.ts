/**
 * Edge cases for the calendar's working-days rules (review of 83cc457,
 * 2026-12-20): a job spanning a weekend, month / year ends and DST, and
 * cancelling the LAST day of a multi-day job, down to the job leaving the
 * calendar when its very last day goes.
 */
import { workRuns, cancelDay, runFields, daysBetween } from "@/lib/work-days";
import { afterVisitRemoved } from "@/lib/day-plan";
import type { Job, ScheduleEntry } from "@/lib/types";

/** What Schedule's save writes for a range: one row per run. */
const rowsFor = (start: string, end: string | null) => workRuns(start, end).map(runFields);

describe("a job spanning a weekend", () => {
  it("Thu – Tue becomes Thu-Fri and Mon-Tue (no Saturday or Sunday row)", () => {
    expect(rowsFor("2026-12-17", "2026-12-22")).toEqual([
      { sched_date: "2026-12-17", end_date: "2026-12-18" },
      { sched_date: "2026-12-21", end_date: "2026-12-22" },
    ]);
  });

  it("Fri – Mon becomes two one-day rows (end_date cleared on each)", () => {
    expect(rowsFor("2026-12-18", "2026-12-21")).toEqual([
      { sched_date: "2026-12-18", end_date: null },
      { sched_date: "2026-12-21", end_date: null },
    ]);
  });

  it("across the year end: Thu Dec 31 – Tue Jan 5", () => {
    // Holidays aren't skipped (no setting for them): Jan 1 stays a work day.
    expect(workRuns("2026-12-31", "2027-01-05")).toEqual([["2026-12-31", "2027-01-01"], ["2027-01-04", "2027-01-05"]]);
  });

  it("across a DST change the days don't skip or repeat (Mar 14 2027, Nov 7 2027)", () => {
    expect(daysBetween("2027-03-13", "2027-03-15")).toEqual(["2027-03-13", "2027-03-14", "2027-03-15"]);
    expect(daysBetween("2027-11-06", "2027-11-08")).toEqual(["2027-11-06", "2027-11-07", "2027-11-08"]);
    expect(workRuns("2027-03-12", "2027-03-16")).toEqual([["2027-03-12", "2027-03-12"], ["2027-03-15", "2027-03-16"]]);
  });

  it("an end before the start is treated as one day (never an empty booking)", () => {
    expect(workRuns("2026-12-21", "2026-12-18")).toEqual([["2026-12-21", "2026-12-21"]]);
  });

  it("a Saturday-to-Monday range drops the Saturday start", () => {
    expect(workRuns("2026-12-19", "2026-12-21")).toEqual([["2026-12-21", "2026-12-21"]]);
  });
});

describe("cancelling the last day of a multi-day job", () => {
  const job = { id: "j1", property: "12 Elm", status: "scheduled", client_signature: "Pat", created_at: "2026-12-01T00:00:00Z" } as unknown as Job;
  const row = (id: string, sched_date: string, end_date: string | null): ScheduleEntry =>
    ({ id, job: "12 Elm", job_id: "j1", note: "", sched_date, ...(end_date ? { end_date } : {}) });

  it("the last day of a two-day row → a one-day row (end_date null)", () => {
    expect(cancelDay({ sched_date: "2026-12-21", end_date: "2026-12-22" }, "2026-12-22").map(runFields))
      .toEqual([{ sched_date: "2026-12-21", end_date: null }]);
  });

  it("the job's final one-day row goes, but the job stays scheduled (its other run is still booked)", () => {
    // Booked Mon Dec 14 – Mon Dec 21 → Dec 14-18 + Dec 21; cancel Dec 21.
    const rows = rowsFor("2026-12-14", "2026-12-21").map((f, i) => row(`s${i}`, f.sched_date, f.end_date));
    expect(rows).toHaveLength(2);
    const last = rows[1];
    expect(cancelDay(last, "2026-12-21")).toEqual([]); // nothing left of that row → delete it
    const r = afterVisitRemoved(last, rows, [job]);
    expect(r.schedule.map((s) => s.id)).toEqual(["s0"]);
    expect(r.status).toBeNull(); // still on the calendar: status unchanged
  });

  it("cancelling the very last remaining day takes the job off the calendar (back to accepted)", () => {
    const only = row("s0", "2026-12-21", null);
    expect(cancelDay(only, "2026-12-21")).toEqual([]);
    const r = afterVisitRemoved(only, [only], [job]);
    expect(r.schedule).toEqual([]);
    expect(r.status).toBe("accepted");
  });

  it("cancelling every day of a run one by one ends with nothing left", () => {
    let runs = cancelDay({ sched_date: "2026-12-14", end_date: "2026-12-16" }, "2026-12-16");
    expect(runs).toEqual([["2026-12-14", "2026-12-15"]]);
    runs = cancelDay({ ...runFields(runs[0]) }, "2026-12-15");
    expect(runs).toEqual([["2026-12-14", "2026-12-14"]]);
    expect(cancelDay({ ...runFields(runs[0]) }, "2026-12-14")).toEqual([]);
  });
});
