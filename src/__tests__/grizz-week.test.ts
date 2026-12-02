/**
 * Ask Grizz — "plan the week": their choices → week / days / crew / hours,
 * the plan as the card shows it, the "has the calendar changed" check, and
 * the rule that the server never runs it.
 */
import { mondayOf, nothingToPlan, planGrid, planStillFits, resolveWeek, weekInputError, weekResult, type WeekChoice } from "@/lib/grizz/week";
import { GRIZZ_ACT_TOOLS, actionBlocked, actionNeedsJob, isGrizzAction, isPhoneAction, displayItems, blockedBlock, type ChatMessage } from "@/lib/grizz/turn";
import { GRIZZ_OWN_TOOLS } from "@/lib/grizz/own";
import { collectWeek, planWrites, toPlanInput } from "@/lib/dispatch-week";
import { planWeek } from "@/lib/route-plan";
import type { Job, ScheduleEntry } from "@/lib/types";

// Monday 2026-12-07 … Saturday 2026-12-12.
const SUN = "2026-12-06", MON = "2026-12-07", TUE = "2026-12-08", WED = "2026-12-09", THU = "2026-12-10", FRI = "2026-12-11", SAT = "2026-12-12";
const people = [{ id: "a", name: "Ann Lee" }, { id: "b", name: "Bo Diaz" }, { id: "c", name: "Ann Marie Cole" }];
const env = (today: string, hourNow = 8, saved = {}) => ({ today, hourNow, people, saved });
const val = (r: ReturnType<typeof resolveWeek>): WeekChoice => { if (!r.ok) throw new Error(r.error); return r.value; };

describe("plan_week is an action the phone carries out", () => {
  it("is on the action list, needs no job, and is marked as the phone's", () => {
    expect((GRIZZ_ACT_TOOLS as readonly string[]).includes("plan_week")).toBe(true);
    expect(isGrizzAction("plan_week")).toBe(true);
    expect(actionNeedsJob("plan_week")).toBe(false);
    expect(isPhoneAction("plan_week")).toBe(true);
    expect(isPhoneAction("schedule_job")).toBe(false);
    expect(GRIZZ_OWN_TOOLS.find((t) => t.name === "plan_week")?.scope).toBe("schedule:write");
  });
  it("a badly formed request never becomes a card", () => {
    expect(actionBlocked("plan_week", {})).toBeNull();
    expect(actionBlocked("plan_week", { week: "next", days: ["mon", "Wed"], crew: ["Ann"], start_time: "7:30 am" })).toBeNull();
    expect(actionBlocked("plan_week", { week: "soon" })).toMatch(/week must be/);
    expect(actionBlocked("plan_week", { days: ["sun"] })).toMatch(/days must be/);
    expect(actionBlocked("plan_week", { end_time: "late" })).toMatch(/end_time/);
    expect(actionBlocked("plan_week", { leave_out_job_ids: ["x"] })).toMatch(/job ids/);
    expect(weekInputError({ crew: "Ann" })).toMatch(/crew must be/);
  });
  it("one answered \"nothing to plan\" shows no card", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "plan the week" },
      { role: "assistant", content: [{ type: "tool_use", id: "w1", name: "plan_week", input: {} }] },
      { role: "user", content: [blockedBlock("w1", "Nothing to plan")] },
    ];
    expect(displayItems(msgs).filter((i) => i.kind === "action")).toEqual([]);
    expect(displayItems(msgs.slice(0, 2)).filter((i) => i.kind === "action")).toHaveLength(1);
  });
});

describe("resolveWeek: their choices, else the Dispatch screen's defaults", () => {
  it("defaults to the weekdays still ahead this week", () => {
    expect(mondayOf(WED)).toBe(MON);
    expect(mondayOf(SUN)).toBe("2026-11-30");
    const c = val(resolveWeek({}, env(WED)));
    expect(c.days).toEqual([WED, THU, FRI]);
    expect(c.rolled).toBe(false);
    expect([c.startHHMM, c.endHHMM, c.includeQuoted, c.replan]).toEqual(["08:00", "17:00", false, false]);
    expect(c.crew.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
  it("after 2 PM today is no longer bookable", () => {
    expect(val(resolveWeek({}, env(WED, 14))).days).toEqual([THU, FRI]);
  });
  it("with no days left and no week named, it plans next week and says so", () => {
    const c = val(resolveWeek({}, env(SAT)));
    expect(c.rolled).toBe(true);
    expect(c.days[0]).toBe("2026-12-14");
    expect(c.days).toHaveLength(5);
    // Named this week with nothing left: an error to ask about, not a silent switch.
    const r = resolveWeek({ week: "this" }, env(SAT));
    expect(r.ok).toBe(false);
  });
  it("\"next\", a date in the week, and picked days", () => {
    expect(val(resolveWeek({ week: "next" }, env(WED))).days[0]).toBe("2026-12-14");
    expect(val(resolveWeek({ week: "2026-12-17" }, env(WED))).weekStart).toBe("2026-12-14");
    expect(val(resolveWeek({ days: ["sat", "Mon", "mon"] , week: "next" }, env(WED))).days).toEqual(["2026-12-14", "2026-12-19"]);
  });
  it("crew by full name or an unambiguous first name; an unknown or unclear name is an error", () => {
    expect(val(resolveWeek({ crew: ["bo", "ANN LEE"] }, env(MON))).crew.map((p) => p.id)).toEqual(["b", "a"]);
    const two = resolveWeek({ crew: ["Ann"] }, env(MON)); // Ann Lee or Ann Marie Cole?
    expect(two.ok).toBe(false);
    const none = resolveWeek({ crew: ["Zed"] }, env(MON));
    expect(none.ok === false && none.error).toMatch(/Zed.*Ann Lee, Bo Diaz/);
  });
  it("uses the Dispatch screen's saved hours and who's off, unless told otherwise", () => {
    const saved = { crewOff: ["b"], start: "07:00", end: "15:30" };
    const c = val(resolveWeek({}, env(MON, 8, saved)));
    expect(c.crew.map((p) => p.id)).toEqual(["a", "c"]);
    expect([c.startHHMM, c.endHHMM]).toEqual(["07:00", "15:30"]);
    const o = val(resolveWeek({ crew: ["Bo Diaz"], start_time: "9:00 am", end_time: "6 pm", include_quotes: true, replan_booked: true }, env(MON, 8, saved)));
    expect(o.crew.map((p) => p.id)).toEqual(["b"]);
    expect([o.startHHMM, o.endHHMM, o.includeQuoted, o.replan]).toEqual(["09:00", "18:00", true, true]);
  });
  it("refuses an empty crew and a day under an hour", () => {
    expect(resolveWeek({}, { today: MON, hourNow: 8, people: [] }).ok).toBe(false);
    expect(resolveWeek({ start_time: "08:00", end_time: "08:30" }, env(MON)).ok).toBe(false);
  });
});

// ── A real plan through the real engine ─────────────────────────────────────

const mkJob = (id: string, property: string, status: Job["status"], hrs: number, client: string): Job => ({
  id, property, client, job_date: "", rooms: "{}", total: 0, total_labor: 0, total_mat: 0, total_hrs: hrs,
  status, created_by: "", created_at: "2026-12-01T12:00:00Z", trade: "", callback: false, is_upsell: false, requested_tech: "",
});
const jobs = [
  mkJob("j1", "100 E Main", "scheduled", 3, "Dana White"),
  mkJob("j2", "200 W Oak", "accepted", 3, "Pat Hall"),
  mkJob("j3", "300 N Elm", "accepted", 2, "Lee Park"),
  mkJob("j4", "1 Nowhere Rd", "accepted", 2, "Lost Soul"),
];
const schedule: ScheduleEntry[] = [{ id: "e1", job: "100 E Main", job_id: "j1", sched_date: MON, note: "" } as ScheduleEntry];
const PTS: Record<string, { lat: number; lng: number }> = {
  "100 E Main": { lat: 37.69, lng: -97.33 }, "200 W Oak": { lat: 37.7, lng: -97.35 }, "300 N Elm": { lat: 37.72, lng: -97.3 },
};

function built() {
  const choice = val(resolveWeek({ crew: ["Ann Lee"], days: ["mon", "tue"] }, env(SUN)));
  const { pool, booked } = collectWeek({ jobs, schedule, timeEntries: [], crew: choice.crew, days: choice.days, includeQuoted: false, dayMin: 540 });
  const { input, noLocation } = toPlanInput({ pool, booked, coords: (a) => PTS[a.trim()], days: choice.days, crew: choice.crew, replanBooked: false, leaveOut: [], base: { lat: 37.68, lng: -97.34 }, timeOff: [], opts: { dayStartMin: 480, dayEndMin: 1020 } });
  const plan = planWeek(input);
  const { posts, patches } = planWrites(plan, { booked, crew: choice.crew, replanBooked: false });
  return { choice, pool, booked, plan, posts, patches, noLocation, grid: planGrid({ plan, choice, booked, pool, jobs, noLocation, posts, patches }) };
}

describe("planGrid: what the card shows is what will be written", () => {
  it("lists each day's stops per tech, with customer, time and what is new", () => {
    const b = built();
    const g = b.grid;
    expect([g.from, g.to]).toEqual([MON, TUE]);
    expect(g.crew).toEqual(["Ann Lee"]);
    expect(g.hours).toBe("8:00 AM to 5:00 PM");
    const stops = g.days.flatMap((d) => d.techs.flatMap((t) => t.stops));
    expect(stops.map((s) => s.address).sort()).toEqual(["100 E Main", "200 W Oak", "300 N Elm"]);
    expect(stops.find((s) => s.address === "200 W Oak")).toMatchObject({ customer: "Pat Hall", isNew: true });
    expect(stops.find((s) => s.address === "100 E Main")).toMatchObject({ customer: "Dana White", isNew: false });
    expect(stops.every((s) => /^\d{1,2}:\d{2} (AM|PM)$/.test(s.time))).toBe(true);
    // The counts are the writes: two new jobs booked, the booked visit given a time + tech.
    expect([g.newJobs, g.moved, g.retimed]).toEqual([b.posts.length, 0, b.patches.length]);
    expect(g.newJobs).toBe(2);
    expect(g.retimed).toBe(1);
    // The job the map couldn't find is named, not silently dropped.
    expect(g.noLocation).toEqual(["1 Nowhere Rd"]);
  });
  it("weekResult tells Grizz what happened, briefly", () => {
    const g = built().grid;
    const r = weekResult(g, { done: 3, failed: 0 });
    expect(r).toMatchObject({ applied: true, new_jobs_booked: 2, writes_that_failed: 0, no_map_location: ["1 Nowhere Rd"] });
    expect(JSON.stringify(r).length).toBeLessThan(2000);
    expect(weekResult(g, { done: 0, failed: 3 }).applied).toBe(false);
  });
});

describe("planStillFits: Confirm writes only onto the calendar the plan was made from", () => {
  it("fits when nothing changed", () => {
    expect(planStillFits(built(), { jobs, schedule })).toBe(true);
  });
  it("does not when a waiting job got booked meanwhile, was archived or is gone", () => {
    const b = built();
    expect(planStillFits(b, { jobs, schedule: [...schedule, { id: "e9", job: "200 W Oak", job_id: "j2", sched_date: WED, note: "" } as ScheduleEntry] })).toBe(false);
    expect(planStillFits(b, { jobs: jobs.map((j) => (j.id === "j3" ? { ...j, archived: true } : j)), schedule })).toBe(false);
    expect(planStillFits(b, { jobs: jobs.filter((j) => j.id !== "j2"), schedule })).toBe(false);
  });
  it("does not when a booked visit it touches was moved, re-noted or removed", () => {
    const b = built();
    expect(planStillFits(b, { jobs, schedule: [{ ...schedule[0], sched_date: TUE }] })).toBe(false);
    expect(planStillFits(b, { jobs, schedule: [{ ...schedule[0], note: "🕐 10:00" }] })).toBe(false);
    expect(planStillFits(b, { jobs, schedule: [] })).toBe(false);
  });
});

describe("nothingToPlan", () => {
  it("says why, and mentions unapproved quotes only when they weren't included", () => {
    expect(nothingToPlan({ waiting: 0, quotedWaiting: 2, includeQuoted: false, leftOut: 0, noLocation: 0, unplaced: 0 })).toMatch(/no approved jobs.*2 quoted jobs/);
    expect(nothingToPlan({ waiting: 0, quotedWaiting: 2, includeQuoted: true, leftOut: 0, noLocation: 0, unplaced: 0 })).not.toMatch(/quoted/);
    expect(nothingToPlan({ waiting: 3, quotedWaiting: 0, includeQuoted: false, leftOut: 0, noLocation: 1, unplaced: 2 })).toMatch(/3 waiting jobs: 1 had an address.*2 didn't fit/);
  });
});
