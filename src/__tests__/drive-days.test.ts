/**
 * Drive-time scheduling rules (lib/drive-days). Wichita-ish coordinates: one
 * hundredth of a degree is about 0.7 mi, so "north" stops are ~25 min from
 * the shop and ~2 min from each other.
 */
import { dayDrive, dayTrier, daysToTry, plausible, sameStreetVisit, suggestDays, targetFor, type Target } from "@/lib/drive-days";
import { collectWeek } from "@/lib/dispatch-week";
import type { Job, ScheduleEntry, TimeOffRequest } from "@/lib/types";

const MON = "2026-10-19", TUE = "2026-10-20", WED = "2026-10-21", THU = "2026-10-22", FRI = "2026-10-23", SAT = "2026-10-24", NEXT_MON = "2026-10-26";
const crew = [{ id: "a", name: "Ann" }];
const two = [...crew, { id: "b", name: "Bo" }];
const SHOP = { lat: 37.69, lng: -97.33 };
const MAP: Record<string, { lat: number; lng: number }> = {
  "1 North St": { lat: 37.82, lng: -97.33 },
  "2 North St": { lat: 37.825, lng: -97.335 },
  "3 South St": { lat: 37.56, lng: -97.33 },
  "9 Elsewhere": { lat: 41.6, lng: -93.6 }, // Des Moines: a wrong match
};
const coords = (a: string) => MAP[a.trim()];

const mkJob = (id: string, property: string, hrs: number, extra: Partial<Job> = {}): Job => ({
  id, property, client: "", job_date: "", rooms: "{}", total: 0, total_labor: 0, total_mat: 0, total_hrs: hrs,
  status: "accepted", created_by: "", created_at: "2026-10-01T12:00:00Z", trade: "", callback: false, is_upsell: false, requested_tech: "",
  ...extra,
});
const mkEntry = (id: string, job: string, day: string, note = "", extra: Partial<ScheduleEntry> = {}): ScheduleEntry =>
  ({ id, job, sched_date: day, note, ...extra });

const setup = (o: {
  target: Job; others?: Job[]; schedule: ScheduleEntry[]; edit?: ScheduleEntry; people?: typeof crew; picked?: number; fixedMin?: number;
  partOfTeam?: boolean; timeOff?: TimeOffRequest[]; base?: typeof SHOP | null; days?: string[]; startMinByDay?: Record<string, number>; address?: string;
}) => {
  const people = o.people ?? crew;
  const jobs = [o.target, ...(o.others || [])];
  const days = o.days ?? [MON, TUE, WED, THU, FRI];
  const target: Target = targetFor({ address: o.address ?? o.target.property, job: o.target, edit: o.edit, schedule: o.schedule, jobs, crew: people, picked: o.picked ?? 0, fixedMin: o.fixedMin });
  const { booked } = collectWeek({ jobs, schedule: o.schedule.filter((e) => e.id !== o.edit?.id), timeEntries: [], crew: people, days: [...days, SAT, NEXT_MON], includeQuoted: false, dayMin: 540 });
  const tryDay = dayTrier({ target, pt: coords(target.address)!, booked, coords, base: o.base === undefined ? SHOP : o.base, crew: people, timeOff: o.timeOff || [], startMinByDay: o.startMinByDay, partOfTeam: o.partOfTeam });
  return { target, booked, tryDay, ideas: suggestDays(tryDay, daysToTry(days[0], booked, 8), target.days > 1) };
};

describe("suggesting a day", () => {
  const north = mkJob("n", "2 North St", 2, { status: "scheduled" });
  const south = mkJob("s", "3 South St", 2, { status: "scheduled" });

  it("picks the day already out that way, not the one across town", () => {
    const { ideas } = setup({ target: mkJob("t", "1 North St", 2), others: [north, south], schedule: [
      mkEntry("e1", "3 South St", TUE, "🕐 09:00 · 👷 Ann", { job_id: "s" }),
      mkEntry("e2", "2 North St", THU, "🕐 09:00 · 👷 Ann", { job_id: "n" }),
    ] });
    expect(ideas.map((i) => i.day)).toEqual([THU]);
    expect(ideas[0].near).toEqual({ address: "2 North St", min: 1 });
    expect(ideas[0].addMin).toBeLessThan(5);
    expect(ideas[0].ownMin).toBeGreaterThan(40);
    expect(ideas[0].time >= "11:00").toBe(true); // after the 9:00-11:00 visit
  });

  it("never offers a day the job doesn't fit in", () => {
    const { tryDay, ideas } = setup({ target: mkJob("t", "1 North St", 4), others: [mkJob("n", "2 North St", 7, { status: "scheduled" })], schedule: [
      mkEntry("e2", "2 North St", THU, "🕐 08:30 · 👷 Ann", { job_id: "n" }),
    ] });
    expect(tryDay(THU).fits).toBe(false);
    expect(ideas).toEqual([]);
  });

  it("counts a booked stop that isn't on the map as taking up the day", () => {
    const { tryDay } = setup({ target: mkJob("t", "1 North St", 4), others: [mkJob("x", "Unknown Rd", 8, { status: "scheduled" })], schedule: [
      mkEntry("e", "Unknown Rd", THU, "🕐 08:00 · 👷 Ann", { job_id: "x" }),
    ] });
    expect(tryDay(THU)).toMatchObject({ fits: false, near: null });
  });

  it("keeps a promised time: a day where it clashes is out", () => {
    const o = { target: mkJob("t", "1 North St", 2), others: [north], schedule: [mkEntry("e2", "2 North St", THU, "🕐 09:00 · 👷 Ann", { job_id: "n" })] };
    expect(setup({ ...o, fixedMin: 9 * 60 }).ideas).toEqual([]);
    expect(setup({ ...o, fixedMin: 13 * 60 }).ideas[0]).toMatchObject({ day: THU, time: "13:00" });
  });

  it("today only has the hours that are left", () => {
    const o = { target: mkJob("t", "1 North St", 3), others: [north], schedule: [mkEntry("e2", "2 North St", MON, "👷 Ann", { job_id: "n" })] };
    expect(setup(o).ideas[0]?.day).toBe(MON);
    expect(setup({ ...o, startMinByDay: { [MON]: 14 * 60 } }).ideas).toEqual([]);
  });

  it("skips someone's approved day off, and plans the crew that's picked", () => {
    const schedule = [mkEntry("e2", "2 North St", THU, "🕐 09:00 · 👷 Ann", { job_id: "n" })];
    const timeOff = [{ id: "r", user_id: "b", status: "approved", start_date: THU, end_date: THU } as unknown as TimeOffRequest];
    const both = setup({ target: mkJob("t", "1 North St", 4), others: [north], schedule, people: two, picked: 2 });
    expect(both.ideas[0]).toMatchObject({ day: THU, techIds: ["a", "b"] });
    expect(setup({ target: mkJob("t", "1 North St", 4), others: [north], schedule, people: two, picked: 2, timeOff }).ideas).toEqual([]);
  });

  it("offers a Saturday only when there's already work that day", () => {
    expect(daysToTry(MON, [], 8)).toEqual([MON, TUE, WED, THU, FRI, NEXT_MON]);
    expect(daysToTry(MON, [{ day: SAT }], 8)).toContain(SAT);
  });

  it("doesn't suggest a day the job is already on, but another job next door counts", () => {
    const t = mkJob("t", "1 North St", 4, { status: "scheduled" });
    const mine = mkEntry("me", "1 North St", TUE, "🕐 09:00 · 👷 Ann", { job_id: "t" });
    const alone = setup({ target: t, schedule: [mine] });
    expect(alone.ideas).toEqual([]);
    expect(alone.tryDay(TUE)).toMatchObject({ own: true, near: null });
    const twin = setup({ target: t, others: [mkJob("u", "1 North St", 1, { status: "scheduled" })], schedule: [mine, mkEntry("e", "1 North St", THU, "👷 Ann", { job_id: "u" })] });
    expect(twin.ideas.map((i) => i.day)).toEqual([THU]);
  });

  it("a visit nobody is on yet doesn't fill the day of the person picked", () => {
    const o = { target: mkJob("t", "1 North St", 4), others: [mkJob("n", "2 North St", 8, { status: "scheduled" })], schedule: [mkEntry("e", "2 North St", THU, "", { job_id: "n" })], picked: 1 };
    expect(setup(o).tryDay(THU).fits).toBe(false);
    const part = setup({ ...o, partOfTeam: true }).tryDay(THU);
    expect(part.fits).toBe(true);
    expect(part.near).toMatchObject({ address: "2 North St" });
  });

  it("no shop address: goes by the nearest stop alone", () => {
    const { ideas } = setup({ target: mkJob("t", "1 North St", 2), others: [north], base: null, schedule: [mkEntry("e2", "2 North St", THU, "👷 Ann", { job_id: "n" })] });
    expect(ideas[0]).toMatchObject({ day: THU, ownMin: null });
  });
});

describe("jobs that take several days", () => {
  it("gets the first stretch of working days with room, over the weekend", () => {
    const { target, ideas } = setup({ target: mkJob("t", "1 North St", 20, { rooms: JSON.stringify({ crewSize: 1 }) }), others: [mkJob("s", "3 South St", 8, { status: "scheduled" })], schedule: [
      mkEntry("e1", "3 South St", TUE, "🕐 08:30 · 👷 Ann", { job_id: "s" }),
    ] });
    expect(target.days).toBe(3);
    expect(ideas[0]).toMatchObject({ day: WED, end: FRI });
    const later = setup({ target: mkJob("t", "1 North St", 20, { rooms: JSON.stringify({ crewSize: 1 }) }), schedule: [], days: [THU] });
    expect(later.ideas[0]).toMatchObject({ day: THU, end: NEXT_MON });
  });
  it("never starts on a Saturday, even one with work on it", () => {
    const { tryDay, ideas } = setup({ target: mkJob("t", "1 North St", 20, { rooms: JSON.stringify({ crewSize: 1 }) }), others: [mkJob("s", "3 South St", 1, { status: "scheduled" })], days: [SAT],
      schedule: [mkEntry("e1", "3 South St", SAT, "👷 Ann", { job_id: "s" })] });
    expect(ideas.map((i) => i.day)).not.toContain(SAT);
    expect(ideas[0].day).toBe(NEXT_MON);
    expect(tryDay(SAT).day).toBe(NEXT_MON);
  });
});

describe("the visit's own length", () => {
  const job = mkJob("t", "1 North St", 12, { status: "scheduled" });
  const s1 = mkEntry("s1", "1 North St", MON, "", { job_id: "t", end_date: TUE });
  const s2 = mkEntry("s2", "1 North St", THU, "", { job_id: "t" });
  const base = { address: job.property, job, jobs: [job], crew, picked: 1 };
  it("moving one visit plans that visit's share, not the whole job", () => {
    expect(targetFor({ ...base, edit: s2, schedule: [s1, s2] })).toMatchObject({ totalMin: 240, days: 1 });
    expect(targetFor({ ...base, edit: s1, schedule: [s1, s2] })).toMatchObject({ totalMin: 480, days: 2 });
  });
  it("another visit to a booked job isn't the whole job again", () => {
    expect(targetFor({ ...base, schedule: [s1] })).toMatchObject({ totalMin: 240, days: 1 });
  });
  it("says when the hours are a guess", () => {
    expect(targetFor({ ...base, job: mkJob("z", "1 North St", 0), schedule: [] })).toMatchObject({ guessed: true, totalMin: 120, days: 1 });
  });
  it("a visit being moved is not its own neighbor", () => {
    const { ideas } = setup({ target: mkJob("t", "1 North St", 2, { status: "scheduled" }), schedule: [mkEntry("me", "1 North St", TUE, "👷 Ann", { job_id: "t" })], edit: mkEntry("me", "1 North St", TUE, "👷 Ann", { job_id: "t" }) });
    expect(ideas).toEqual([]);
  });
});

describe("driving per day in the week view", () => {
  const n = (address: string, time = "", c = ["Ann"]) => ({ address, time, crew: c });
  it("drives in time order and fits untimed stops in cheaply", () => {
    const zigzag = dayDrive({ stops: [n("1 North St", "08:00"), n("3 South St", "10:00"), n("2 North St", "13:00")], coords, base: SHOP })!;
    const tidy = dayDrive({ stops: [n("1 North St", "08:00"), n("3 South St", "10:00"), n("2 North St")], coords, base: SHOP })!;
    expect(tidy.min).toBeLessThan(zigzag.min - 20);
    expect(tidy).toMatchObject({ trips: 1, missing: 0 });
  });
  it("people on the same visit ride together; others are their own trip", () => {
    expect(dayDrive({ stops: [n("1 North St", "", ["Ann", "Bo"]), n("2 North St", "", ["Bo"])], coords, base: SHOP })!.trips).toBe(1);
    expect(dayDrive({ stops: [n("1 North St", "", ["Ann"]), n("2 North St", "", ["Bo"])], coords, base: SHOP })!.trips).toBe(2);
    expect(dayDrive({ stops: [n("1 North St", "", ["Ann"]), n("2 North St", "", [])], coords, base: SHOP })!.trips).toBe(1);
  });
  it("leaves out stops it can't place and says how many; nothing placed = no number", () => {
    expect(dayDrive({ stops: [n("1 North St"), n("Unknown Rd")], coords, base: SHOP })).toMatchObject({ missing: 1, trips: 1 });
    expect(dayDrive({ stops: [n("Unknown Rd")], coords, base: SHOP })).toBeNull();
    expect(dayDrive({ stops: [n("1 North St")], coords, base: null })).toBeNull();
  });
  it("a match in another state is a wrong match, not a six-hour drive", () => {
    expect(plausible(MAP["9 Elsewhere"], SHOP)).toBeNull();
    expect(dayDrive({ stops: [n("9 Elsewhere")], coords, base: SHOP })).toBeNull();
  });
});

describe("no location: street name only", () => {
  it("matches the street, not words every address has", () => {
    const schedule = [mkEntry("a", "200 N Oak Ave", TUE), mkEntry("b", "455 S Maple Ave", WED), mkEntry("old", "12 Maple", "2026-10-01")];
    expect(sameStreetVisit("100 S Maple Ave, Wichita, KS", schedule, MON)).toEqual({ day: WED, address: "455 S Maple Ave" });
    expect(sameStreetVisit("77 N Elm Ave", schedule, MON)).toBeNull();
  });
  it("a job already under way suggests today, never a day gone by", () => {
    expect(sameStreetVisit("100 Maple St", [mkEntry("b", "455 Maple Ave", MON, "", { end_date: FRI })], WED)).toEqual({ day: WED, address: "455 Maple Ave" });
  });
});
