/**
 * Ask Grizz, phase 3: the tools only Grizz has. The pure rules (lib/grizz/own.ts)
 * and the two actions run through his runner against a recording fake database
 * (lib/grizz/tools.ts).
 */
jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/lib/api-auth", () => ({ serviceClient: () => { throw new Error("no db in tests"); } }));
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn(), resolveRecipients: jest.fn(async () => []) }));
jest.mock("@/lib/anthropic-server", () => ({ callClaude: jest.fn() }));

import {
  GRIZZ_OWN_TOOLS, LONG_SHIFT_HOURS, checkLead, checkMove, clockRollup, movedEnd, movedNote, payrollRollup, periodStart,
} from "@/lib/grizz/own";
import { grizzRunTool, GRIZZ_ALL_TOOLS } from "@/lib/grizz/tools";
import { grizzScopes } from "@/lib/grizz/turn";
import { TOOLS, type AgentCtx } from "@/lib/agent/server";
import { resetMemoryLimits } from "@/lib/rate-limit";
import type { TimeEntry } from "@/lib/types";

const JOB = "11111111-2222-4333-8444-555555555555";
const CREW = ["Alex Kim", "Jordan Lee"];

describe("Grizz's own tools", () => {
  it("don't reuse an agent tool's name, and each has a scope and a schema", () => {
    const agent = new Set(TOOLS.map((t) => t.name));
    for (const t of GRIZZ_OWN_TOOLS) {
      expect(agent.has(t.name)).toBe(false);
      expect(t.scope).toMatch(/:(read|write)$/);
      expect(t.inputSchema.type).toBe("object");
    }
    expect(GRIZZ_ALL_TOOLS).toHaveLength(TOOLS.length + GRIZZ_OWN_TOOLS.length);
  });
});

describe("periods", () => {
  it("start on the right day and default to the calendar month", () => {
    // 2026-12-02 is a Wednesday.
    expect(periodStart("this_week", "2026-12-02")).toEqual({ period: "this_week", from: "2026-11-30" });
    expect(periodStart("this_week", "2026-11-30").from).toBe("2026-11-30"); // Monday
    expect(periodStart("this_week", "2026-12-06").from).toBe("2026-11-30"); // Sunday
    expect(periodStart("this_month", "2026-12-02").from).toBe("2026-12-01");
    expect(periodStart("this_year", "2026-12-02").from).toBe("2026-01-01");
    expect(periodStart("last_30_days", "2026-12-02").from).toBe("2026-11-03");
    for (const p of [undefined, "", "all_time", 7]) expect(periodStart(p, "2026-12-02")).toEqual({ period: "this_month", from: "2026-12-01" });
  });
});

describe("who is on the clock", () => {
  const now = Date.parse("2026-12-02T20:00:00Z");
  const today = (iso: string) => iso.startsWith("2026-12-02");
  it("lists open shifts, flags a forgotten one, and sums today's finished hours", () => {
    const r = clockRollup([
      { user_name: "Alex Kim", job: "17 Birch Ln", job_id: JOB, start_time: "2026-12-02T14:30:00Z", end_time: "", hours: 0 },
      { user_name: "Jordan Lee", job: "9 Oak St", start_time: "2026-11-30T14:00:00Z", end_time: null, hours: 0 },
      { user_name: "Alex Kim", job: "2 Elm", start_time: "2026-12-02T12:00:00Z", end_time: "2026-12-02T14:00:00Z", hours: 2 },
      { user_name: "Alex Kim", job: "2 Elm", start_time: "2026-12-02T10:00:00Z", end_time: "2026-12-02T11:30:00Z", hours: 1.5 },
      { user_name: "Sam Rivera", job: "x", start_time: "2026-12-01T12:00:00Z", end_time: "2026-12-01T20:00:00Z", hours: 8 },
      { user_name: "Bad Row", start_time: "not a time", end_time: "" },
      { user_name: "No Start", end_time: "" },
    ], now, today);
    expect(r.open).toEqual([
      { name: "Jordan Lee", job: "9 Oak St", job_id: null, since: "2026-11-30T14:00:00Z", hours_so_far: 54, probably_forgot_to_clock_out: true },
      { name: "Alex Kim", job: "17 Birch Ln", job_id: JOB, since: "2026-12-02T14:30:00Z", hours_so_far: 5.5, probably_forgot_to_clock_out: false },
    ]);
    expect(r.finished_today).toEqual([{ name: "Alex Kim", hours: 3.5 }]);
    expect(LONG_SHIFT_HOURS).toBe(16);
  });
  it("nobody working = empty lists", () => {
    expect(clockRollup([], now, today)).toEqual({ open: [], finished_today: [] });
  });
});

describe("payroll due", () => {
  const e = (o: Partial<TimeEntry>): TimeEntry => ({ id: "x", job: "", entry_date: "2026-12-01", hours: 0, end_time: "2026-12-01T20:00:00Z", ...o } as TimeEntry);
  it("is unpaid hours times the real rate; no rate pays $0 and is named", () => {
    const r = payrollRollup(
      [
        { id: "a", name: "Alex Kim", rate: 28 },
        { id: "j", name: "Jordan Lee", rate: 0 },
        { id: "s", name: "Sam Rivera", rate: 65 },
        { id: "p", name: "Pending Pat", rate: 30, status: "pending" },
      ],
      [
        e({ user_id: "a", hours: 6.5 }), e({ user_id: "a", hours: 3.25 }),
        e({ user_id: "a", hours: 8, paid_at: "2026-11-28" }),
        e({ user_id: "j", hours: 4 }),
        // Still clocked in: nothing owed yet.
        e({ user_id: "s", hours: 0, end_time: "" }),
        e({ user_id: "p", hours: 5 }),
      ],
    );
    expect(r.people).toEqual([
      { name: "Alex Kim", unpaid_hours: 9.75, pay: 273, pay_rate_set: true },
      { name: "Jordan Lee", unpaid_hours: 4, pay: 0, pay_rate_set: false },
    ]);
    expect(r.total_due).toBe(273);
    expect(r.total_hours).toBe(13.75);
    expect(r.missing_pay_rate).toEqual(["Jordan Lee"]);
  });
});

describe("moving a visit", () => {
  const base = { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-07" };
  it("keeps time and crew unless new ones are given", () => {
    expect(checkMove(base, CREW)).toEqual({ ok: true, value: { jobId: JOB, from: "2026-12-04", to: "2026-12-07", time: null, crew: null } });
    expect(checkMove({ ...base, time: "2:30 pm", crew: ["alex kim", "Alex Kim"] }, CREW)).toEqual({ ok: true, value: { jobId: JOB, from: "2026-12-04", to: "2026-12-07", time: "14:30", crew: ["Alex Kim"] } });
    const old = "🕐 10:00 · 👷 Alex Kim · bring ladder";
    expect(movedNote(old, { time: null, crew: null })).toBe("🕐 10:00 · 👷 Alex Kim · bring ladder");
    expect(movedNote(old, { time: "14:30", crew: null })).toBe("🕐 14:30 · 👷 Alex Kim · bring ladder");
    expect(movedNote(old, { time: null, crew: ["Jordan Lee"] })).toBe("🕐 10:00 · 👷 Jordan Lee · bring ladder");
    expect(movedNote("", { time: null, crew: null })).toBe("");
    expect(movedNote(null, { time: "09:00", crew: null })).toBe("🕐 09:00");
  });
  it("refuses a bad request rather than guessing", () => {
    expect(checkMove({ ...base, job_id: "the Miller job" }, CREW)).toEqual({ ok: false, error: "job_id must be a job id" });
    expect(checkMove({ ...base, to_date: "Monday" }, CREW).ok).toBe(false);
    expect(checkMove({ ...base, to_date: "2026-12-04" }, CREW)).toEqual({ ok: false, error: expect.stringMatching(/same day/) });
    expect(checkMove({ ...base, time: "after lunch" }, CREW)).toEqual({ ok: false, error: "time must look like 09:00 or 2:30 pm" });
    expect(checkMove({ ...base, crew: ["Alex", "Jordan Lee"] }, CREW)).toEqual({ ok: false, error: "unknown crew member: Alex" });
  });
  it("a multi-day visit keeps its length", () => {
    expect(movedEnd("2026-12-04", "2026-12-07", "2026-12-06")).toBe("2026-12-09");
    expect(movedEnd("2026-12-30", "2026-12-28", "2027-01-01")).toBe("2026-12-30");
    for (const end of [null, undefined, "", "2026-12-04", "soon"]) expect(movedEnd("2026-12-04", "2026-12-07", end)).toBeNull();
  });
});

describe("a new lead", () => {
  it("takes what was said and nothing more", () => {
    expect(checkLead({ customer_name: "  Pat   Hall ", description: " Fence gate sags and won't latch ", phone: "+1 (316) 555-0142", email: "Pat@Example.com ", street: "9 Oak St", city: "Derby" })).toEqual({
      ok: true,
      value: { name: "Pat Hall", description: "Fence gate sags and won't latch", phone: "3165550142", email: "pat@example.com", street: "9 Oak St", city: "Derby", state: "", zip: "" },
    });
    expect(checkLead({ customer_name: "Pat Hall", description: "Fence" })).toEqual({ ok: true, value: { name: "Pat Hall", description: "Fence", phone: "", email: "", street: "", city: "", state: "", zip: "" } });
  });
  it("asks again instead of saving a broken name, request, phone or email", () => {
    expect(checkLead({ description: "Fence" }).ok).toBe(false);
    expect(checkLead({ customer_name: "P", description: "Fence" }).ok).toBe(false);
    expect(checkLead({ customer_name: "Pat Hall", description: " " }).ok).toBe(false);
    expect(checkLead({ customer_name: "Pat Hall", description: "Fence", phone: "555-0142" })).toEqual({ ok: false, error: expect.stringMatching(/phone/) });
    expect(checkLead({ customer_name: "Pat Hall", description: "Fence", email: "pat at example" })).toEqual({ ok: false, error: expect.stringMatching(/email/) });
  });
});

// ── The two actions through Grizz's runner ──────────────────────────────────

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  const writes: { table: string; op: string; row: Row; where: Row }[] = [];
  let seq = 0;
  const from = (table: string) => {
    const where: Row = {};
    let op = "select";
    let row: Row = {};
    const rows = () => (tables[table] || []).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
    const b: Record<string, unknown> = {};
    for (const m of ["select", "gte", "lte", "is", "limit", "in", "order", "range"]) b[m] = () => b;
    b.eq = (k: string, v: unknown) => { where[k] = v; return b; };
    b.insert = (r: Row) => { op = "insert"; row = { id: `new-${++seq}`, ...r }; (tables[table] ||= []).push(row); writes.push({ table, op, row, where: {} }); return b; };
    b.update = (r: Row) => { op = "update"; row = r; return b; };
    const run = () => {
      if (op === "update") { const hit = rows(); hit.forEach((h) => Object.assign(h, row)); writes.push({ table, op, row, where: { ...where } }); return { data: hit.map((h) => ({ id: h.id })), error: null }; }
      if (op === "insert") return { data: [row], error: null };
      return { data: rows(), error: null };
    };
    b.maybeSingle = async () => ({ data: (run().data as Row[])[0] ?? null, error: null });
    b.single = async () => ({ data: (run().data as Row[])[0] ?? null, error: null });
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res);
    return b;
  };
  return { db: { from } as unknown as AgentCtx["supabase"], writes, tables };
}

describe("Grizz's runner", () => {
  beforeEach(() => resetMemoryLimits());
  const ctx = (db: AgentCtx["supabase"], role = "owner"): AgentCtx => ({ supabase: db, orgId: "org1", keyId: null, userId: "u1", scopes: grizzScopes(role) });
  const seed = () => fakeDb({
    organizations: [{ id: "org1", booking_tz: "America/Chicago" }],
    profiles: [{ id: "u1", org_id: "org1", name: "Sam Rivera", status: "active" }, { id: "u2", org_id: "org1", name: "Alex Kim", status: "active" }],
    jobs: [{ id: JOB, org_id: "org1", status: "scheduled", archived: false }],
    schedule: [
      { id: "s1", org_id: "org1", job_id: JOB, sched_date: "2026-12-04", end_date: null, note: "🕐 10:00 · 👷 Alex Kim · bring ladder" },
      { id: "s2", org_id: "org1", job_id: JOB, sched_date: "2026-12-09", end_date: null, note: "" },
    ],
    customers: [{ id: "c1", org_id: "org1", name: "Dana White", phone: "316.555.0101", email: "" }],
    addresses: [],
  });

  it("moves the one visit, keeps its time and crew, and logs it", async () => {
    const f = seed();
    const r = await grizzRunTool(ctx(f.db), "move_visit", { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-07" }, "grizz");
    expect(r).toEqual({ ok: true, data: { job_id: JOB, moved_from: "2026-12-04", moved_to: "2026-12-07", end_date: null, note: "🕐 10:00 · 👷 Alex Kim · bring ladder" } });
    expect(f.tables.schedule.map((s) => s.sched_date)).toEqual(["2026-12-07", "2026-12-09"]);
    const upd = f.writes.find((w) => w.table === "schedule");
    // Only that visit, in this business, and only if it is still on the old day.
    expect(upd?.where).toEqual({ id: "s1", org_id: "org1", sched_date: "2026-12-04" });
    expect(f.writes.find((w) => w.table === "api_activity")?.row).toEqual(expect.objectContaining({ tool: "move_visit", via: "grizz", key_id: null, ok: true, job_id: JOB }));
  });
  it("won't move a visit that isn't there, or onto a day the job already has", async () => {
    const f = seed();
    const none = await grizzRunTool(ctx(f.db), "move_visit", { job_id: JOB, from_date: "2026-12-05", to_date: "2026-12-07" }, "grizz");
    expect(none).toEqual({ ok: false, status: 404, error: "this job has no visit on 2026-12-05; its visits are on 2026-12-04, 2026-12-09" });
    const clash = await grizzRunTool(ctx(f.db), "move_visit", { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-09" }, "grizz");
    expect(clash).toEqual({ ok: false, status: 409, error: "this job already has a visit on 2026-12-09" });
    const other = await grizzRunTool({ ...ctx(f.db), orgId: "org2" }, "move_visit", { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-07" }, "grizz");
    expect(other).toEqual({ ok: false, status: 404, error: "no such job in this business" });
    expect(f.writes.filter((w) => w.table === "schedule")).toEqual([]);
  });
  it("adds a lead for a new customer, and reuses the customer when the phone matches", async () => {
    const f = seed();
    const fresh = await grizzRunTool(ctx(f.db), "add_lead", { customer_name: "Pat Hall", phone: "316-555-0142", description: "Fence gate sags", street: "9 Oak St", city: "Derby" }, "grizz");
    if (!fresh.ok) throw new Error(fresh.error);
    expect(fresh.data).toEqual(expect.objectContaining({ status: "lead", used_existing_customer: false }));
    const job = f.tables.jobs.find((j) => j.id === fresh.data.job_id) as Row;
    expect(job).toEqual(expect.objectContaining({ org_id: "org1", client: "Pat Hall", property: "9 Oak St, Derby", status: "lead", created_by: "Sam Rivera", total: 0 }));
    expect(JSON.parse(job.rooms as string)).toEqual({ leadDescription: "Fence gate sags", leadPhotos: [], leadVia: "grizz" });
    expect(f.tables.customers).toHaveLength(2);
    expect(f.tables.customers[1]).toEqual(expect.objectContaining({ name: "Pat Hall", phone: "(316) 555-0142", email: null }));

    const again = await grizzRunTool(ctx(f.db), "add_lead", { customer_name: "Dana W", phone: "(316) 555-0101", description: "Also a leaky faucet" }, "grizz");
    if (!again.ok) throw new Error(again.error);
    expect(again.data).toEqual(expect.objectContaining({ customer_id: "c1", used_existing_customer: true }));
    expect(f.tables.customers).toHaveLength(2);
    expect((f.tables.jobs.find((j) => j.id === again.data.job_id) as Row).property).toBe("(address pending)");
  });
  it("crew can't run any of them", async () => {
    const f = seed();
    for (const name of GRIZZ_OWN_TOOLS.map((t) => t.name)) {
      const r = await grizzRunTool(ctx(f.db, "tech"), name, { job_id: JOB, from_date: "2026-12-04", to_date: "2026-12-07", customer_name: "Pat Hall", description: "x y z" }, "grizz");
      expect(r.ok).toBe(false);
      expect(!r.ok && r.status).toBe(403);
    }
    expect(f.writes.filter((w) => w.table !== "api_activity")).toEqual([]);
  });
});

// ── Job budget + change orders (2026-12-04) ─────────────────────────────────

import { budgetList, budgetRow, changeOrderRefused, checkChangeOrder } from "@/lib/grizz/own";
import { jobMargin } from "@/lib/job-margin";
import { readChangeOrders } from "@/lib/change-orders";

describe("job budget", () => {
  const who = { id: JOB, customer: "Ben Turner", address: "55 Cedar Way", status: "active" };
  const quoted = { total: 2100, total_labor: 1200, total_mat: 600, total_hrs: 16 };
  const now = Date.parse("2026-12-04T18:00:00Z");
  it("says over, close or on track in plain numbers", () => {
    const over = budgetRow(who, jobMargin({ job: quoted, entries: [{ user_id: "u2", hours: 20 }], receipts: [{ amount: 300 }], rates: new Map([["u2", 25]]), now }));
    expect(over).toEqual(expect.objectContaining({
      job_id: JOB, state: "over", hours_quoted: 16, hours_used: 20, hours_percent_used: 125, hours_left: 0, hours_over: 4,
      materials_quoted: 600, materials_spent: 300, materials_percent_used: 50, price: 2100, labor_cost_so_far: 500, profit_so_far: 1300,
    }));
    const close = budgetRow(who, jobMargin({ job: quoted, entries: [{ user_id: "u2", hours: 13 }], now }));
    expect(close).toEqual(expect.objectContaining({ state: "close", hours_left: 3 }));
    expect(close).not.toHaveProperty("hours_over");
    expect(budgetRow(who, jobMargin({ job: quoted, entries: [{ user_id: "u2", hours: 4 }], now })).state).toBe("on_track");
    // A shift still open counts up to now.
    const open = budgetRow(who, jobMargin({ job: quoted, entries: [{ user_id: "u2", hours: 0, start_time: "2026-12-04T15:00:00Z", end_time: "" }], now }));
    expect(open).toEqual(expect.objectContaining({ hours_used: 3, someone_on_the_clock_now: true }));
    // Nothing quoted: no percent to give.
    expect(budgetRow(who, jobMargin({ job: {}, entries: [{ hours: 2 }], now }))).toEqual(expect.objectContaining({ state: "nothing_quoted_to_compare", hours_used: 2 }));
  });
  it("lists only the jobs worth a look, worst first", () => {
    const r = (state: string, p: number) => ({ state, hours_percent_used: p });
    const l = budgetList([r("on_track", 20), r("close", 85), r("over", 110), r("over", 140), r("nothing_quoted_to_compare", 0)]);
    expect(l).toEqual(expect.objectContaining({ jobs_being_worked: 5, over: 2, close: 1, on_track: 1, nothing_quoted_to_compare: 1 }));
    expect(l.jobs.map((j) => j.hours_percent_used)).toEqual([140, 110, 85]);
    expect(budgetList(Array.from({ length: 20 }, () => r("over", 120)), 15)).toEqual(expect.objectContaining({ more_not_shown: 5 }));
  });
});

describe("change order rules", () => {
  it("needs a job and a title, and never invents numbers", () => {
    expect(checkChangeOrder({ job_id: JOB, title: " Replace rotted subfloor ", amount: 240, hours: 2 })).toEqual({ ok: true, value: { jobId: JOB, title: "Replace rotted subfloor", note: "", amount: 240, hours: 2, materials: 0 } });
    expect(checkChangeOrder({ job_id: JOB, title: "Extra outlet" })).toEqual({ ok: true, value: expect.objectContaining({ amount: 0 }) });
    expect(checkChangeOrder({ job_id: "x", title: "Extra outlet" }).ok).toBe(false);
    expect(checkChangeOrder({ job_id: JOB, title: " " }).ok).toBe(false);
    expect(checkChangeOrder({ job_id: JOB, title: "Extra outlet", amount: "about 200" })).toEqual({ ok: false, error: "amount must be a number" });
    expect(checkChangeOrder({ job_id: JOB, title: "Extra outlet", amount: 100, materials: 150 }).ok).toBe(false);
  });
  it("only on a job whose quote is approved and not paid", () => {
    for (const s of ["accepted", "scheduled", "active", "complete", "invoiced"]) expect(changeOrderRefused({ status: s })).toBeNull();
    expect(changeOrderRefused({ status: "quoted" })).toMatch(/isn't yet/);
    expect(changeOrderRefused({ status: "lead" })).toMatch(/isn't yet/);
    expect(changeOrderRefused({ status: "paid" })).toMatch(/already paid/);
    expect(changeOrderRefused({ status: "active", archived: true })).toMatch(/archived/);
  });
});

describe("Grizz's runner: budget and change orders", () => {
  beforeEach(() => resetMemoryLimits());
  const ctx = (db: AgentCtx["supabase"], role = "owner"): AgentCtx => ({ supabase: db, orgId: "org1", keyId: null, userId: "u1", scopes: grizzScopes(role) });
  const seed = (status = "active") => fakeDb({
    profiles: [{ id: "u1", org_id: "org1", name: "Sam Rivera", rate: 0 }, { id: "u2", org_id: "org1", name: "Alex Kim", rate: 25 }],
    jobs: [{ id: JOB, org_id: "org1", status, archived: false, client: "Ben Turner", property: "55 Cedar Way", created_at: "2026-11-01", rooms: JSON.stringify({ jobNotes: "gate code 4411" }), total: 2100, total_labor: 1200, total_mat: 600, total_hrs: 16 }],
    time_entries: [{ org_id: "org1", user_id: "u2", job_id: JOB, job: "55 Cedar Way", hours: 20, amount: 0, start_time: "2026-12-01T14:00:00Z", end_time: "2026-12-02T10:00:00Z" }],
    receipts: [{ org_id: "org1", job_id: JOB, amount: 300 }],
  });

  it("reports a job that is over, for the list and for one job", async () => {
    const f = seed();
    const all = await grizzRunTool(ctx(f.db), "job_budget", {}, "grizz");
    if (!all.ok) throw new Error(all.error);
    expect(all.data).toEqual(expect.objectContaining({ jobs_being_worked: 1, over: 1, close: 0 }));
    expect((all.data.jobs as Row[])[0]).toEqual(expect.objectContaining({ job_id: JOB, customer: "Ben Turner", state: "over", hours_used: 20, hours_over: 4, profit_so_far: 1300 }));
    const one = await grizzRunTool(ctx(f.db), "job_budget", { job_id: JOB }, "grizz");
    expect(one.ok && (one.data.job as Row).state).toBe("over");
    expect((await grizzRunTool(ctx(f.db), "job_budget", { job_id: "nope" }, "grizz")).ok).toBe(false);
    // Reads only.
    expect(f.writes.filter((w) => w.table !== "api_activity")).toEqual([]);
  });

  it("drafts a change order without touching the price or the rest of the job", async () => {
    const f = seed();
    const r = await grizzRunTool(ctx(f.db), "add_change_order", { job_id: JOB, title: "Replace rotted subfloor", amount: 240, hours: 2 }, "grizz");
    if (!r.ok) throw new Error(r.error);
    expect(r.data).toEqual(expect.objectContaining({ job_id: JOB, change_order_number: 1, status: "draft", price: 240 }));
    const job = f.tables.jobs[0];
    const blob = JSON.parse(job.rooms as string);
    expect(blob.jobNotes).toBe("gate code 4411");
    expect(readChangeOrders(job.rooms)).toEqual([expect.objectContaining({ n: 1, title: "Replace rotted subfloor", amount: 240, hours: 2, status: "draft", created_by: "Sam Rivera" })]);
    expect(job.total).toBe(2100);
    const upd = f.writes.find((w) => w.table === "jobs");
    expect(Object.keys(upd?.row || {})).toEqual(["rooms"]);
    expect(upd?.where).toEqual({ id: JOB, org_id: "org1", status: "active" });
    // No price given: saved, and the answer says it still needs one.
    const bare = await grizzRunTool(ctx(f.db), "add_change_order", { job_id: JOB, title: "Extra outlet" }, "grizz");
    expect(bare.ok && bare.data).toEqual(expect.objectContaining({ change_order_number: 2, price: null, next: expect.stringMatching(/NO price/) }));
  });

  it("refuses a job that isn't approved yet, is paid, or belongs to someone else", async () => {
    for (const s of ["quoted", "paid"]) {
      const f = seed(s);
      const r = await grizzRunTool(ctx(f.db), "add_change_order", { job_id: JOB, title: "Extra outlet", amount: 90 }, "grizz");
      expect(r.ok).toBe(false);
      expect(f.writes.filter((w) => w.table === "jobs")).toEqual([]);
    }
    const f = seed();
    const other = await grizzRunTool({ ...ctx(f.db), orgId: "org2" }, "add_change_order", { job_id: JOB, title: "Extra outlet", amount: 90 }, "grizz");
    expect(other).toEqual({ ok: false, status: 404, error: "no such job in this business" });
  });
});
