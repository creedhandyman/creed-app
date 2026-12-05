import { upcomingVisits, visitText } from "@/lib/customer-visits";

// The /status page showed job_date (the day the lead was made) next to
// "Scheduled", so a customer booked for Sat, Dec 5 saw "2026-11-27" and no
// real appointment. The visit line now comes from the schedule rows.
describe("customer-facing visits on the status page", () => {
  const today = "2026-12-02";

  it("a booked visit reads as its day and the note's start time", () => {
    const v = upcomingVisits([{ sched_date: "2026-12-05", end_date: null, note: "🕐 09:30 · 👷 Bernard, Alexander Esau · Park Ridge paint" }], today);
    expect(v).toEqual([{ date: "2026-12-05", end: null, time: "09:30", requested: false }]);
    expect(visitText(v[0])).toBe("Sat, Dec 5 at 9:30 AM");
  });

  it("never carries the note (crew names) to the customer", () => {
    const v = upcomingVisits([{ sched_date: "2026-12-05", note: "🕐 09:30 · 👷 Bernard" }], today);
    expect(JSON.stringify(v)).not.toContain("Bernard");
  });

  it("past visits drop off; a multi-day visit still under way stays", () => {
    const v = upcomingVisits([
      { sched_date: "2026-11-30", note: "🕐 08:00" },
      { sched_date: "2026-12-01", end_date: "2026-12-03", note: "" },
    ], today);
    expect(v).toHaveLength(1);
    expect(visitText(v[0])).toBe("Tue, Dec 1 – Thu, Dec 3");
  });

  it("soonest first, the note's time wins over start_time, requested bookings are marked", () => {
    const v = upcomingVisits([
      { sched_date: "2026-12-09", note: "🕐 1:30pm" },
      { sched_date: "2026-12-04", start_time: "09:00:00", note: "🕐 14:00", booking_status: "requested" },
    ], today);
    expect(v.map(visitText)).toEqual(["Fri, Dec 4 at 2:00 PM", "Wed, Dec 9 at 1:30 PM"]);
    expect(v[0].requested).toBe(true);
  });

  it("a date-only day is read as that local day, not shifted by UTC", () => {
    expect(visitText({ date: "2026-12-05", end: null, time: "", requested: false })).toBe("Sat, Dec 5");
  });

  it("skips malformed rows", () => {
    expect(upcomingVisits([{ sched_date: "" }, { sched_date: "12/5/2026" }], today)).toEqual([]);
  });
});

test("customer page shows the note's (moved) time over a stale start_time", () => {
  const { upcomingVisits: uv } = jest.requireActual("@/lib/customer-visits") as typeof import("@/lib/customer-visits");
  expect(uv([{ sched_date: "2026-12-08", start_time: "10:00", note: "🕐 14:00" }], "2026-12-05")[0].time).toBe("14:00");
});
