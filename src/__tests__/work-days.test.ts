import { workRuns, cancelDay, daysBetween, toRuns, runFields } from "@/lib/work-days";

describe("workRuns — multi-day bookings skip non-working days", () => {
  it("a one-day visit stays on its day, even a Saturday", () => {
    expect(workRuns("2026-12-12", null)).toEqual([["2026-12-12", "2026-12-12"]]);
    expect(workRuns("2026-12-12", "2026-12-12")).toEqual([["2026-12-12", "2026-12-12"]]);
  });

  it("a 3-week range becomes one run per working week, no weekends", () => {
    // Mon Dec 7 – Wed Dec 23, 2026
    expect(workRuns("2026-12-07", "2026-12-23")).toEqual([
      ["2026-12-07", "2026-12-11"],
      ["2026-12-14", "2026-12-18"],
      ["2026-12-21", "2026-12-23"],
    ]);
  });

  it("a range starting or ending on a weekend drops those days", () => {
    // Sat Dec 5 – Sun Dec 13
    expect(workRuns("2026-12-05", "2026-12-13")).toEqual([["2026-12-07", "2026-12-11"]]);
  });

  it("a weekend-only range is kept as booked", () => {
    expect(workRuns("2026-12-12", "2026-12-13")).toEqual([["2026-12-12", "2026-12-13"]]);
  });

  it("honours a custom set of working days", () => {
    // Mon–Sat business: Dec 7 – Dec 14 → Mon-Sat, then Mon
    expect(workRuns("2026-12-07", "2026-12-14", [1, 2, 3, 4, 5, 6])).toEqual([
      ["2026-12-07", "2026-12-12"],
      ["2026-12-14", "2026-12-14"],
    ]);
  });
});

describe("cancelDay — removes only that one day", () => {
  it("the only day → nothing left (delete the row)", () => {
    expect(cancelDay({ sched_date: "2026-12-15" }, "2026-12-15")).toEqual([]);
  });

  it("first or last day shrinks the row", () => {
    expect(cancelDay({ sched_date: "2026-12-14", end_date: "2026-12-18" }, "2026-12-14")).toEqual([["2026-12-15", "2026-12-18"]]);
    expect(cancelDay({ sched_date: "2026-12-14", end_date: "2026-12-18" }, "2026-12-18")).toEqual([["2026-12-14", "2026-12-17"]]);
  });

  it("a middle day splits the row in two", () => {
    expect(cancelDay({ sched_date: "2026-12-14", end_date: "2026-12-18" }, "2026-12-16")).toEqual([
      ["2026-12-14", "2026-12-15"],
      ["2026-12-17", "2026-12-18"],
    ]);
  });

  it("an older range row keeps its other days (weekends included) as they were", () => {
    const runs = cancelDay({ sched_date: "2026-12-07", end_date: "2026-12-23" }, "2026-12-12");
    expect(runs).toEqual([["2026-12-07", "2026-12-11"], ["2026-12-13", "2026-12-23"]]);
  });

  it("a day the row doesn't cover leaves it alone", () => {
    expect(cancelDay({ sched_date: "2026-12-14", end_date: "2026-12-15" }, "2026-12-20")).toEqual([["2026-12-14", "2026-12-15"]]);
  });
});

describe("helpers", () => {
  it("daysBetween crosses month ends", () => {
    expect(daysBetween("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });
  it("toRuns groups consecutive days", () => {
    expect(toRuns(["2026-12-03", "2026-12-01", "2026-12-02", "2026-12-05"])).toEqual([["2026-12-01", "2026-12-03"], ["2026-12-05", "2026-12-05"]]);
  });
  it("runFields clears end_date for one day", () => {
    expect(runFields(["2026-12-01", "2026-12-01"])).toEqual({ sched_date: "2026-12-01", end_date: null });
    expect(runFields(["2026-12-01", "2026-12-03"])).toEqual({ sched_date: "2026-12-01", end_date: "2026-12-03" });
  });
});
