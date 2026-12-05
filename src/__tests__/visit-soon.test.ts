import { jobIsOver, leadMinutes, remindWindow, reminderKey, reminderText, visitCrew, visitStart, visitsStartingSoon, type SoonRow } from "@/lib/visit-soon";

const row = (o: Partial<SoonRow>): SoonRow => ({ id: "s1", sched_date: "2026-12-04", note: "", ...o });
const at = (hhmm: string, date = "2026-12-04") => { const [h, m] = hhmm.split(":").map(Number); return { date, minutes: h * 60 + m }; };

describe("which visits start soon", () => {
  it("picks a visit about 30 minutes before, once per 10-minute run", () => {
    const rows = [row({ note: "🕐 09:00 · 👷 Alex Kim" })];
    expect(visitsStartingSoon(rows, at("08:20"))).toEqual([]);          // 40 min: too early
    expect(visitsStartingSoon(rows, at("08:30"))).toEqual([{ row: rows[0], start: "09:00", mins: 30 }]);
    expect(visitsStartingSoon(rows, at("08:40"))).toHaveLength(1);       // a missed run still catches it
    expect(visitsStartingSoon(rows, at("08:45"))).toEqual([]);          // 15 min or less: too late to be useful
    expect(visitsStartingSoon(rows, at("09:05"))).toEqual([]);
    // Off the 10-minute grid: 09:05 is caught by the 08:30 run (35 min), 09:07 by 08:40.
    expect(visitsStartingSoon([row({ note: "🕐 09:05" })], at("08:30"))).toHaveLength(1);
    expect(visitsStartingSoon([row({ note: "🕐 09:07" })], at("08:30"))).toEqual([]);
    expect(visitsStartingSoon([row({ note: "🕐 09:07" })], at("08:40"))).toHaveLength(1);
  });
  it("needs a start time, the right day and a confirmed visit", () => {
    expect(visitsStartingSoon([row({ note: "👷 Alex Kim · bring ladder" })], at("08:30"))).toEqual([]);
    expect(visitsStartingSoon([row({ note: "🕐 09:00", sched_date: "2026-12-05" })], at("08:30"))).toEqual([]);
    expect(visitsStartingSoon([row({ note: "🕐 09:00", sched_date: "2026-12-03" })], at("08:30"))).toEqual([]);
    expect(visitsStartingSoon([row({ start_time: "09:00", booking_status: "requested" })], at("08:30"))).toEqual([]);
    expect(visitsStartingSoon([row({ start_time: "09:00", booking_status: "confirmed" })], at("08:30"))).toHaveLength(1);
    // A multi-day visit reminds on each of its days.
    const multi = row({ note: "🕐 09:00", sched_date: "2026-12-02", end_date: "2026-12-04" });
    expect(visitsStartingSoon([multi], at("08:30", "2026-12-03"))).toHaveLength(1);
    expect(visitsStartingSoon([multi], at("08:30", "2026-12-05"))).toEqual([]);
  });
  it("reads the time from the note first, then the row, in any of its spellings", () => {
    expect(visitStart({ start_time: "13:30:00", note: "🕐 09:00" })).toBe("09:00");
    expect(visitStart({ start_time: "13:30:00", note: "" })).toBe("13:30");
    expect(visitStart({ note: "🕐 2:00pm · 👷 Alex" })).toBe("14:00");
    expect(visitStart({ note: "🕐 9:05" })).toBe("09:05");
    expect(visitStart({ start_time: "soon", note: "" })).toBe("");
    expect(visitStart({ note: "no time here" })).toBe("");
  });
});

describe("the business's choice of how long before", () => {
  it("not set = 30 minutes, 0 = off, anything odd = 30", () => {
    for (const v of [null, undefined, "", "soon", NaN]) expect(leadMinutes(v)).toBe(30);
    expect(leadMinutes(0)).toBe(0);
    expect(leadMinutes(-5)).toBe(0);
    expect(leadMinutes(45)).toBe(45);
    expect(leadMinutes("60")).toBe(60);
    expect(leadMinutes(3)).toBe(10);
    expect(leadMinutes(999)).toBe(120);
  });
  it("moves the window with the lead time, and off sends nothing", () => {
    const rows = [row({ note: "🕐 09:00" })];
    expect(remindWindow(30)).toEqual({ after: 15, upTo: 35 });
    expect(remindWindow(15)).toEqual({ after: 0, upTo: 20 });
    expect(visitsStartingSoon(rows, at("08:30"), 0)).toEqual([]);
    expect(visitsStartingSoon(rows, at("08:00"), 60)).toHaveLength(1);
    expect(visitsStartingSoon(rows, at("08:30"), 60)).toEqual([]);   // 60-minute lead: already told at 8:00
    expect(visitsStartingSoon(rows, at("08:15"), 45)).toHaveLength(1);
    expect(visitsStartingSoon(rows, at("08:45"), 15)).toHaveLength(1);
    expect(visitsStartingSoon(rows, at("08:30"), 15)).toEqual([]);   // too early for 15
    expect(visitsStartingSoon(rows, at("09:00"), 15)).toEqual([]);   // already started
  });
});

describe("who and what", () => {
  it("crew = the note's list plus the job's requested tech, once", () => {
    expect(visitCrew({ note: "🕐 09:00 · 👷 Alex Kim, Jordan Lee · ladder" }, "alex kim")).toEqual(["Alex Kim", "Jordan Lee"]);
    expect(visitCrew({ note: "🕐 09:00" }, "Sam Rivera")).toEqual(["Sam Rivera"]);
    expect(visitCrew({ note: "" })).toEqual([]);
  });
  it("skips finished and archived jobs, not a visit with no job", () => {
    for (const s of ["complete", "invoiced", "paid"]) expect(jobIsOver({ status: s })).toBe(true);
    expect(jobIsOver({ status: "scheduled", archived: true })).toBe(true);
    expect(jobIsOver({ status: "scheduled" })).toBe(false);
    expect(jobIsOver({ status: "active" })).toBe(false);
    expect(jobIsOver(null)).toBe(false);
  });
  it("says the start time, where and who for, and keys one reminder per person per start", () => {
    const text = reminderText({ start: "09:00" }, { address: "55 Cedar Way, Goddard", customer: "Ben Turner" });
    expect(text).toEqual({ title: "Job starts at 9:00 AM", body: "55 Cedar Way, Goddard · Ben Turner" });
    expect(reminderText({ start: "13:30" }, {})).toEqual({ title: "Job starts at 1:30 PM", body: "Open your schedule to see where." });
    expect(reminderKey("u1", text)).toBe(reminderKey("u1", { ...text }));
    expect(reminderKey("u1", text)).not.toBe(reminderKey("u2", text));
    expect(reminderKey("u1", text)).not.toBe(reminderKey("u1", reminderText({ start: "13:30" }, { address: "55 Cedar Way, Goddard", customer: "Ben Turner" })));
  });
});

describe("visitStart: the note's time wins over a stale start_time (2.0 sweep)", () => {
  const { visitStart: vs } = jest.requireActual("@/lib/visit-soon") as typeof import("@/lib/visit-soon");
  it("a visit moved in Google / by Grizz (note rewritten, start_time not) reminds at the new time", () => {
    expect(vs({ start_time: "10:00:00", note: "🕐 2:00pm · 👷 Ann" })).toBe("14:00");
  });
  it("start_time still works when the note has no time", () => {
    expect(vs({ start_time: "10:00:00", note: "gate code 1234" })).toBe("10:00");
  });
});
