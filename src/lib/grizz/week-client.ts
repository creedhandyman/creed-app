"use client";
/**
 * Ask Grizz — "plan the week", the phone's side. Builds the plan the way the
 * Dispatch screen does (same store data, same saved settings, same address
 * locations kept on this phone, same engine) and writes it through the same
 * path (lib/dispatch-apply). The rules are in lib/grizz/week.ts.
 */
import { useStore } from "../store";
import { applyPlanWrites } from "../dispatch-apply";
import { collectWeek, planWrites, toPlanInput, type BookedVisit, type SchedulePatch, type SchedulePost } from "../dispatch-week";
import { cityContext, geocodeAddress, hasGeocodeCache } from "../geo";
import { localYmd } from "../day-plan";
import { hhmmToMin, planWeek, type LatLng } from "../route-plan";
import { nothingToPlan, planGrid, planStillFits, resolveWeek, weekResult, type WeekGrid } from "./week";
import type { ToolResultBlock } from "./turn";
import { fillClients } from "../agent/read";

/** The Dispatch screen's saved settings (who's off, working hours). */
const OPTS_KEY = "c_disp_opts";

export interface BuiltWeek {
  grid: WeekGrid;
  posts: SchedulePost[];
  patches: SchedulePatch[];
  booked: BookedVisit[];
}

export type BuildOut = { ok: true; week: BuiltWeek } | { ok: false; error: string };

/** One build at a time: uncached addresses are looked up about one a second. */
let chain: Promise<unknown> = Promise.resolve();

export function buildWeek(input: unknown, onStep: (done: number, of: number) => void): Promise<BuildOut> {
  const run = () => build(input, onStep).catch((): BuildOut => ({ ok: false, error: "The planner failed on this phone. Suggest the Dispatch tab instead." }));
  const p = chain.then(run, run);
  chain = p;
  return p;
}

async function build(input: unknown, onStep: (done: number, of: number) => void): Promise<BuildOut> {
  const st = useStore.getState();
  let saved: { crewOff?: string[]; start?: string; end?: string } = {};
  try { saved = JSON.parse(localStorage.getItem(OPTS_KEY) || "{}") || {}; } catch { /* */ }
  const now = new Date();
  const today = localYmd();
  const r = resolveWeek(input, { today, hourNow: now.getHours(), people: st.profiles.map((p) => ({ id: p.id, name: p.name })), saved });
  if (!r.ok) return r;
  const c = r.value;
  const startMin = hhmmToMin(c.startHHMM) ?? 480;
  const endMin = hhmmToMin(c.endHHMM) ?? 1020;
  const dayMin = Math.max(60, endMin - startMin);

  const { pool, booked } = collectWeek({ jobs: st.jobs, schedule: st.schedule, timeEntries: st.timeEntries, crew: c.crew, days: c.days, includeQuoted: c.includeQuoted, dayMin });
  const wanted = pool.filter((p) => !c.leaveOut.includes(p.job.id));

  // Where everything is. Looked-up addresses stay on the phone.
  const baseAddr = (st.org?.address || "").trim();
  const addrs = [...new Set([
    ...(baseAddr ? [baseAddr] : []),
    ...booked.filter((b) => !b.external).map((b) => b.entry.job),
    ...wanted.map((p) => p.job.property),
  ].map((a) => a.trim()).filter(Boolean))];
  const ctx = cityContext(st.org?.address);
  const found = new Map<string, LatLng | null>();
  for (let i = 0; i < addrs.length; i++) {
    onStep(i + 1, addrs.length);
    const had = hasGeocodeCache(addrs[i]);
    found.set(addrs[i], await geocodeAddress(addrs[i], ctx));
    if (!had && i < addrs.length - 1) await new Promise((res) => setTimeout(res, 1100));
  }

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const startMinByDay = c.days.includes(today) ? { [today]: Math.ceil((nowMin + 15) / 15) * 15 } : undefined;
  const { input: planInput, noLocation } = toPlanInput({
    pool, booked, coords: (a) => found.get(a.trim()), days: c.days, crew: c.crew, replanBooked: c.replan,
    leaveOut: c.leaveOut, base: baseAddr ? found.get(baseAddr) ?? null : null, timeOff: st.timeOffRequests, startMinByDay,
    opts: { dayStartMin: startMin, dayEndMin: endMin },
  });
  const plan = planWeek(planInput);
  const { posts, patches } = planWrites(plan, { booked, crew: c.crew, replanBooked: c.replan });
  if (!posts.length && !patches.length) {
    const quotedWaiting = c.includeQuoted ? 0 : collectWeek({ jobs: st.jobs, schedule: st.schedule, timeEntries: [], crew: [], days: [], includeQuoted: true, dayMin }).pool.filter((p) => p.job.status === "quoted").length;
    return { ok: false, error: nothingToPlan({ waiting: pool.length, quotedWaiting, includeQuoted: c.includeQuoted, leftOut: pool.length - wanted.length, noLocation: noLocation.length, unplaced: plan.unplaced.length }) };
  }
  return { ok: true, week: { grid: planGrid({ plan, choice: c, booked, pool, jobs: fillClients(st.jobs.map((j) => ({ id: j.id, client: j.client, customer_id: j.customer_id })), new Map(st.customers.map((c) => [c.id, c.name || ""]))), noLocation, posts, patches }), posts, patches, booked } };
}

/** Confirm was tapped: write the plan exactly as the card showed it. */
export async function applyWeek(id: string, week: BuiltWeek | undefined): Promise<ToolResultBlock> {
  const err = (error: string): ToolResultBlock => ({ type: "tool_result", tool_use_id: id, content: JSON.stringify({ error }), is_error: true });
  if (!week) return err("The plan is no longer on this phone. Nothing was booked. Make the plan again.");
  const st = useStore.getState();
  if (!planStillFits(week, { jobs: st.jobs, schedule: st.schedule })) return err("The schedule changed after this plan was made, so nothing was booked. Make the plan again.");
  try {
    const wrote = await applyPlanWrites(week);
    if (!wrote.done) return err("None of the plan could be saved. Nothing was booked. Tell them to check their connection and try again.");
    return { type: "tool_result", tool_use_id: id, content: JSON.stringify(weekResult(week.grid, wrote)) };
  } catch {
    return err("Saving the plan failed partway. Tell them to check the schedule before trying again.");
  }
}
