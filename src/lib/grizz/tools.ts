/**
 * Ask Grizz — the server side of Grizz's own tools (lib/grizz/own.ts has
 * their definitions and pure rules) and the ONE runner Grizz uses:
 * `grizzRunTool` sends an agent-API tool to the shared `runTool`, and one of
 * Grizz's own through the same gate (scope → rate limit → handler → activity
 * log, via "grizz"). The business always comes from ctx; every query is
 * scoped to it.
 *
 * Actions here are only ever reached from grizzAct, i.e. after a tap on the
 * confirm card (lib/grizz/step.ts never runs an action on the model's word).
 */
import { GCAL_WRITE_TOOLS, logActivity, runTool, TOOLS, type AgentCtx, type ToolResult } from "../agent/server";
import { kickOrgSync } from "../gcal/server";
import { sameCustomer, type CustomerLike } from "../agent/customer-match";
import { withNames } from "../agent/tools-read";
import { readAll, readByIds } from "../big-reads";
import { addChangeOrder, readChangeOrders } from "../change-orders";
import { readBlob } from "../job-blob";
import { entriesForJob, receiptsForJob } from "../job-entries";
import { jobMargin } from "../job-margin";
import { localNow, readBookingSettings } from "../booking";
import { ymdInZone } from "../dates";
import { profitSnapshot } from "../financials";
import { memoryLimit } from "../rate-limit";
import type { Job, Profile, Receipt, TimeEntry } from "../types";
import {
  GRIZZ_OWN_TOOLS, budgetList, budgetRow, changeOrderRefused, checkChangeOrder, checkLead, checkMove, clockRollup, isOwnTool, money, movedEnd, movedNote, payrollRollup, periodStart,
  type ClockRow, type PayPerson,
} from "./own";
import type { ToolDefLike } from "./turn";

/** Everything Grizz can be offered: the agent API's tools plus his own. */
export const GRIZZ_ALL_TOOLS: ToolDefLike[] = [...TOOLS, ...GRIZZ_OWN_TOOLS];

type Out = { result: ToolResult; summary: string; jobId?: string | null };
type Handler = (ctx: AgentCtx, a: Record<string, unknown>) => Promise<Out>;
const fail = (status: number, error: string): Out => ({ result: { ok: false, status, error }, summary: "" });
const ok = (data: Record<string, unknown>, summary: string, jobId?: string | null): Out => ({ result: { ok: true, data }, summary, jobId });

async function orgClock(ctx: AgentCtx): Promise<{ tz: string; today: string }> {
  const { data } = await ctx.supabase.from("organizations").select("booking_tz").eq("id", ctx.orgId).maybeSingle();
  const tz = readBookingSettings((data || {}) as Record<string, unknown>).tz;
  return { tz, today: localNow(new Date(), tz).date };
}

// ── Lookups ─────────────────────────────────────────────────────────────────

const whosOnClock: Handler = async (ctx) => {
  const { tz, today } = await orgClock(ctx);
  // Open shifts are found by "no end time"; a week back is far enough to
  // catch a forgotten clock-out without reading the whole table.
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data, error } = await ctx.supabase.from("time_entries")
    .select("user_id, user_name, job, job_id, start_time, end_time, hours")
    .eq("org_id", ctx.orgId).gte("start_time", since).limit(1000);
  if (error) return fail(500, error.message);
  const r = clockRollup((data || []) as ClockRow[], Date.now(), (iso) => localNow(new Date(iso), tz).date === today);
  const clock = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  return ok({
    timezone: tz, today,
    on_the_clock_now: r.open.map((o) => ({ ...o, since: clock(o.since) })),
    finished_today: r.finished_today,
  }, `${r.open.length} on the clock`);
};

const profitSummary: Handler = async (ctx, a) => {
  const { tz, today } = await orgClock(ctx);
  const { period, from } = periodStart(a.period, today);
  const sb = ctx.supabase;
  const [jobs, entries, receipts, profiles] = await Promise.all([
    readAll((a, b) => sb.from("jobs").select("id, status, total, total_mat, job_date, created_at, archived, property").eq("org_id", ctx.orgId).order("id").range(a, b)),
    readAll((a, b) => sb.from("time_entries").select("id, user_id, user_name, job, job_id, entry_date, hours, amount, paid_at").eq("org_id", ctx.orgId).order("id").range(a, b)),
    readAll((a, b) => sb.from("receipts").select("id, job_id, amount, receipt_date").eq("org_id", ctx.orgId).order("id").range(a, b)),
    sb.from("profiles").select("id, name, rate").eq("org_id", ctx.orgId),
  ]);
  const bad = jobs.error || entries.error || receipts.error || profiles.error;
  if (bad) return fail(500, bad.message);
  // The app's dates are read as local calendar days (financials + dates.ts):
  // the window starts at that same kind of day.
  const [y, m, d] = from.split("-").map(Number);
  const s = profitSnapshot({
    jobs: (jobs.data || []) as unknown as Job[],
    timeEntries: (entries.data || []) as unknown as TimeEntry[],
    receipts: (receipts.data || []) as unknown as Receipt[],
    profiles: (profiles.data || []) as unknown as Profile[],
    rangeStart: new Date(y, m - 1, d),
  });
  return ok({
    timezone: tz, period, from, through: today,
    finished_jobs: s.completed.length,
    revenue: money(s.completedRevenue),
    materials: money(s.materialsForProfit),
    materials_basis: s.actualMaterialsSpent > 0 ? "receipts in the period" : "materials charged on the finished jobs (no receipts in the period)",
    labor_on_finished_jobs: money(s.crewCostOnCompleted),
    net_profit: money(s.netProfit),
    margin_percent: s.completedRevenue > 0 ? Math.round((s.netProfit / s.completedRevenue) * 1000) / 10 : null,
    labor_on_jobs_not_finished_yet: money(s.crewCostOnActive),
    labor_still_owed_to_crew: money(s.crewCostOwed),
    note: "Same rules as the Financials screen. Jobs count in the period by their job date.",
  }, `${period}: net ${money(s.netProfit)}`);
};

const payrollDue: Handler = async (ctx) => {
  const sb = ctx.supabase;
  const [people, entries] = await Promise.all([
    sb.from("profiles").select("id, name, rate, status").eq("org_id", ctx.orgId),
    readAll((a, b) => sb.from("time_entries").select("id, user_id, user_name, hours, paid_at, end_time").eq("org_id", ctx.orgId).is("paid_at", null).order("id").range(a, b)),
  ]);
  const bad = people.error || entries.error;
  if (bad) return fail(500, bad.message);
  const r = payrollRollup((people.data || []) as PayPerson[], (entries.data || []) as unknown as TimeEntry[]);
  return ok({ ...r, where_to_pay: "Creed: Operations → Payroll", note: "Approved quest bonuses are added when payroll is run, not shown here." }, `${r.people.length} people, ${r.total_due} due`);
};

/** Jobs being worked: on the calendar or started. */
const WORKING = ["scheduled", "active"];

const jobBudget: Handler = async (ctx, a) => {
  const sb = ctx.supabase;
  const one = typeof a.job_id === "string" && a.job_id.trim() ? a.job_id.trim() : null;
  if (one && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(one)) return fail(400, "job_id must be a job id");
  // Every job, lightly: which job a time entry with no job id belongs to
  // depends on the oldest job at that address (lib/job-entries).
  const { data: all, error } = await readAll((a, b) => sb.from("jobs").select("id, property, created_at, status, archived").eq("org_id", ctx.orgId).order("id").range(a, b));
  if (error) return fail(500, error.message);
  const light = (all || []) as { id: string; property: string; created_at?: string; status?: string | null; archived?: boolean | null }[];
  const ids = one ? light.filter((j) => j.id === one).map((j) => j.id) : light.filter((j) => !j.archived && WORKING.includes(String(j.status || ""))).map((j) => j.id).slice(0, 300);
  if (one && !ids.length) return fail(404, "no such job in this business");
  if (!ids.length) return ok({ ...budgetList([]), note: "No jobs are scheduled or in progress right now." }, "0 jobs being worked");
  const [full, entries, receipts, profiles] = await Promise.all([
    sb.from("jobs").select("id, client, customer_id, property, created_at, status, rooms, total, total_labor, total_mat, total_hrs").eq("org_id", ctx.orgId).in("id", ids),
    readAll((a, b) => sb.from("time_entries").select("user_id, job_id, job, hours, amount, start_time, end_time").eq("org_id", ctx.orgId).order("id").range(a, b)),
    readByIds(ids, (part) => readAll((a, b) => sb.from("receipts").select("job_id, amount").eq("org_id", ctx.orgId).in("job_id", part).order("id").range(a, b))),
    sb.from("profiles").select("id, rate").eq("org_id", ctx.orgId),
  ]);
  const bad = full.error || entries.error || receipts.error || profiles.error;
  if (bad) return fail(500, bad.message);
  type Full = { id: string; client?: string | null; customer_id?: string | null; property: string; created_at?: string; status?: string | null; rooms?: unknown; total?: number; total_labor?: number; total_mat?: number; total_hrs?: number };
  const jobs = await withNames(ctx, (full.data || []) as unknown as Full[]);
  const rates = new Map(((profiles.data || []) as { id: string; rate?: number | null }[]).map((p) => [p.id, Number(p.rate) || 0]));
  const now = Date.now();
  type Entry = { user_id?: string | null; job_id?: string | null; job: string; hours?: number | null; amount?: number | null; start_time?: string | null; end_time?: string | null };
  const rows = jobs.map((j) => budgetRow(
    { id: j.id, customer: String(j.client || "").slice(0, 80), address: String(j.property || "").slice(0, 120), status: String(j.status || "") },
    jobMargin({
      job: j,
      entries: entriesForJob(j as never, light as never, (entries.data || []) as unknown as Entry[] as never) as Entry[],
      receipts: receiptsForJob(j, (receipts.data || []) as { job_id: string; amount?: number | null }[] as never) as { amount?: number | null }[],
      rates, now,
    }),
  ));
  const basis = "Same rules as the bars on the job screen. Materials spent = receipts saved on the job (cost); materials quoted = what the customer was charged. Profit so far is a running figure, not the final one.";
  if (one) return ok({ job: rows[0], note: basis }, `budget: ${rows[0]?.state}`, one);
  const list = budgetList(rows);
  return ok({ ...list, note: basis }, `${list.over} over, ${list.close} close`);
};

// ── Actions (reached only after a tap on the confirm card) ──────────────────

const moveVisit: Handler = async (ctx, a) => {
  const sb = ctx.supabase;
  const { data: team } = await sb.from("profiles").select("name, status").eq("org_id", ctx.orgId);
  const names = ((team || []) as { name?: string; status?: string }[]).filter((p) => p.status !== "pending" && p.name).map((p) => p.name as string);
  const c = checkMove(a, names);
  if (!c.ok) return fail(400, c.error);
  const m = c.value;
  const { data: job } = await sb.from("jobs").select("id, status, archived").eq("id", m.jobId).eq("org_id", ctx.orgId).maybeSingle();
  if (!job) return fail(404, "no such job in this business");
  if (job.archived) return fail(409, "job is archived; restore it in Creed first");
  const { data: rows, error } = await sb.from("schedule").select("id, sched_date, end_date, note").eq("org_id", ctx.orgId).eq("job_id", job.id).limit(200);
  if (error) return fail(500, error.message);
  const visits = (rows || []) as { id: string | number; sched_date: string; end_date?: string | null; note?: string | null }[];
  const visit = visits.find((v) => v.sched_date === m.from);
  if (!visit) {
    const days = visits.map((v) => v.sched_date).sort();
    return fail(404, days.length ? `this job has no visit on ${m.from}; its visits are on ${days.join(", ")}` : "this job has no visits on the calendar; use schedule_job to add one");
  }
  if (visits.some((v) => v.sched_date === m.to)) return fail(409, `this job already has a visit on ${m.to}`);
  const end = movedEnd(m.from, m.to, visit.end_date);
  const note = movedNote(visit.note, m);
  // Only if the visit is still on the day we read it on.
  const { data: upd, error: upErr } = await sb.from("schedule")
    // New day → the customer's day-before reminder goes out again (2.0 sweep).
    .update({ sched_date: m.to, note, reminder_sent_at: null, ...(visit.end_date ? { end_date: end } : {}) })
    .eq("id", visit.id).eq("org_id", ctx.orgId).eq("sched_date", m.from).select("id");
  if (upErr) return fail(500, upErr.message);
  if (!upd?.length) return fail(409, "that visit was just changed in Creed; look at the schedule again");
  return ok({ job_id: job.id, moved_from: m.from, moved_to: m.to, end_date: end, note: note || null }, `visit ${m.from} → ${m.to}`, job.id);
};

const addLead: Handler = async (ctx, a) => {
  const c = checkLead(a);
  if (!c.ok) return fail(400, c.error);
  const l = c.value;
  const sb = ctx.supabase;
  const { data: all, error: custErr } = await readAll((a, b) => sb.from("customers").select("id, name, phone, email").eq("org_id", ctx.orgId).order("id").range(a, b));
  if (custErr) return fail(500, custErr.message);
  // Phone or email decides; the name alone only when neither was given.
  const hit = sameCustomer((all || []) as CustomerLike[], l.phone || l.email ? { phone: l.phone, email: l.email } : { name: l.name });
  let customerId: string | null = hit?.id ?? null;
  const matched = !!customerId;
  const phoneText = l.phone ? `(${l.phone.slice(0, 3)}) ${l.phone.slice(3, 6)}-${l.phone.slice(6)}` : "";
  if (!customerId) {
    const { data, error } = await sb.from("customers").insert({ org_id: ctx.orgId, name: l.name, type: "individual", phone: phoneText || null, email: l.email || null }).select("id").single();
    if (error) return fail(500, error.message);
    customerId = data.id as string;
  }
  const addressLine = [l.street, l.city, l.state, l.zip].filter(Boolean).join(", ");
  let addressId: string | null = null;
  if (l.street || l.city) {
    const { data, error } = await sb.from("addresses").insert({ org_id: ctx.orgId, customer_id: customerId, street: l.street || null, city: l.city || null, state: l.state || null, zip: l.zip || null }).select("id").single();
    if (error) return fail(500, error.message);
    addressId = data.id as string;
  }
  let by = "Grizz";
  if (ctx.userId) {
    const { data: me } = await sb.from("profiles").select("name").eq("id", ctx.userId).maybeSingle();
    if (me?.name) by = String(me.name);
  }
  const { tz } = await orgClock(ctx);
  const { data: job, error: jobErr } = await sb.from("jobs").insert({
    org_id: ctx.orgId,
    property: addressLine || "(address pending)",
    client: l.name,
    customer_id: customerId,
    address_id: addressId,
    job_date: ymdInZone(Date.now(), 0, tz),
    rooms: JSON.stringify({ leadDescription: l.description, leadPhotos: [], leadVia: "grizz" }),
    total: 0, total_labor: 0, total_mat: 0, total_hrs: 0,
    status: "lead",
    created_by: by,
  }).select("id").single();
  if (jobErr) return fail(500, jobErr.message);
  return ok({ job_id: job.id, customer_id: customerId, used_existing_customer: matched, status: "lead" }, `lead for ${l.name}`, job.id as string);
};

const addChangeOrderDraft: Handler = async (ctx, a) => {
  const c = checkChangeOrder(a);
  if (!c.ok) return fail(400, c.error);
  const v = c.value;
  const sb = ctx.supabase;
  const { data: job, error } = await sb.from("jobs").select("id, status, archived, rooms").eq("id", v.jobId).eq("org_id", ctx.orgId).maybeSingle();
  if (error) return fail(500, error.message);
  if (!job) return fail(404, "no such job in this business");
  const no = changeOrderRefused(job);
  if (no) return fail(409, no);
  let by = "Grizz";
  if (ctx.userId) {
    const { data: me } = await sb.from("profiles").select("name").eq("id", ctx.userId).maybeSingle();
    if (me?.name) by = String(me.name);
  }
  const before = readChangeOrders(job.rooms);
  const list = addChangeOrder(job.rooms, v, { id: crypto.randomUUID(), nowIso: new Date().toISOString(), by });
  if (list.length === before.length) return fail(409, "this job already has as many change orders as it can hold");
  const made = list[list.length - 1];
  // A draft changes no money: only the list in the job's blob. Written only
  // if the job is still in the status we read.
  const { data: upd, error: upErr } = await sb.from("jobs")
    .update({ rooms: JSON.stringify({ ...readBlob(job.rooms), changeOrders: list }) })
    .eq("id", job.id).eq("org_id", ctx.orgId).eq("status", job.status).select("id");
  if (upErr) return fail(500, upErr.message);
  if (!upd?.length) return fail(409, "that job was just changed in Creed; look at it again");
  return ok({
    job_id: job.id, change_order_number: made.n, status: "draft", title: made.title,
    price: made.amount || null,
    next: made.amount
      ? "Saved as a draft. Nothing was sent and the job's price has not changed. They send it to the customer or mark it approved on the job: Money → Change orders."
      : "Saved as a draft with NO price. They need to open the job → Money → Change orders and put a price on it before it can be sent or approved.",
  }, `change order #${made.n} drafted`, job.id as string);
};

// The week plan is built and written on the phone (lib/grizz/week-client.ts),
// from the same data and saved address locations as the Dispatch screen. It
// is never run here, whatever a request says.
const planWeekHere: Handler = async () => fail(400, "The week plan is made and saved on the phone, not here. Nothing was booked.");

const OWN: Record<string, Handler> = {
  plan_week: planWeekHere,
  whos_on_clock: whosOnClock,
  profit_summary: profitSummary,
  payroll_due: payrollDue,
  move_visit: moveVisit,
  add_lead: addLead,
  job_budget: jobBudget,
  add_change_order: addChangeOrderDraft,
};

/** The runner Grizz uses for every tool, his own or the agent API's. */
export async function grizzRunTool(ctx: AgentCtx, name: string, args: unknown, via: "grizz"): Promise<ToolResult> {
  if (!isOwnTool(name)) return runTool(ctx, name, args, via);
  const def = GRIZZ_OWN_TOOLS.find((t) => t.name === name) as ToolDefLike;
  const a = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
  const argJob = typeof a.job_id === "string" ? a.job_id : null;
  const done = async (r: ToolResult, summary: string, jobId: string | null = argJob): Promise<ToolResult> => {
    await logActivity(ctx.supabase, { orgId: ctx.orgId, keyId: null, tool: name, via, ok: r.ok, status: r.ok ? 200 : r.status, summary: r.ok ? summary : `${summary ? summary + ": " : ""}${r.error}`, jobId });
    return r;
  };
  if (!ctx.scopes.includes(def.scope)) return done({ ok: false, status: 403, error: `not allowed (${def.scope})` }, "");
  if (!memoryLimit(`grizz:${ctx.userId || ctx.orgId}`, 30, 60_000)) return done({ ok: false, status: 429, error: "too many calls, slow down" }, "");
  try {
    const out = await OWN[name](ctx, a);
    if (out.result.ok && GCAL_WRITE_TOOLS.has(name)) await kickOrgSync(ctx.orgId);
    return done(out.result, out.summary, out.jobId ?? argJob);
  } catch (e) {
    console.error(`[grizz] ${name} failed:`, e);
    return done({ ok: false, status: 500, error: "server error" }, "");
  }
}
