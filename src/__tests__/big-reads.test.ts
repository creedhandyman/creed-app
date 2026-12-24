/**
 * Reads that outgrow a limit (2026-12-23, same family as 072c80c).
 *  - Supabase returns at most 1,000 rows per read and says nothing about the rest.
 *  - A long `in` list goes in the request address, which is refused over ~25 KB
 *    (about 640 ids).
 * The fake database here behaves the same way.
 */
import fs from "fs";
import path from "path";

type Row = Record<string, unknown>;
const URL_LIMIT = 25_000;
const MAX_ROWS = 1000;
const DB: { tables: Record<string, Row[]>; refused: number; reads: number; fail: string } = { tables: {}, refused: 0, reads: 0, fail: "" };

function from(table: string) {
  const filters: [string, string, unknown][] = [];
  const orders: [string, boolean][] = [];
  let lim = Infinity, lo = 0, hi = Infinity, one = false;
  const f = (op: string) => (c: string, v: unknown) => { filters.push([op, c, v]); return q; };
  const run = () => {
    DB.reads++;
    if (DB.fail === table) return { data: null, error: { message: "db down" } };
    const url = new URLSearchParams(filters.map(([op, c, v]) => [c, op === "in" ? `in.(${(v as unknown[]).join(",")})` : `${op}.${v}`])).toString();
    if (url.length > URL_LIMIT) { DB.refused++; return { data: null, error: { message: "Bad Request" } }; }
    let rows = (DB.tables[table] || []).filter((r) => filters.every(([op, c, v]) => {
      if (op === "eq") return r[c] === v;
      if (op === "in") return (v as unknown[]).includes(r[c]);
      if (op === "gte") return String(r[c]) >= String(v);
      if (op === "lte") return String(r[c]) <= String(v);
      if (op === "is") return (r[c] ?? null) === v;
      return true;
    }));
    rows = [...rows].sort((a, b) => {
      for (const [c, asc] of orders) { const d = String(a[c] ?? "").localeCompare(String(b[c] ?? "")); if (d) return asc ? d : -d; }
      return 0;
    });
    const data = rows.slice(lo, Math.min(hi + 1, lo + lim, lo + MAX_ROWS));
    return one ? { data: data[0] ?? null, error: null } : { data, error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q, update: () => q,
    eq: f("eq"), in: f("in"), gte: f("gte"), lte: f("lte"), is: f("is"), neq: f("neq"), not: () => q, or: () => q,
    order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending !== false]); return q; },
    limit: (n: number) => { lim = n; return q; },
    range: (a: number, b: number) => { lo = a; hi = b; return q; },
    maybeSingle: () => { one = true; return q; },
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve().then(run).then(res, rej),
  };
  return q;
}
const client = { from };
jest.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: (t: string) => from(t) }) }));
jest.mock("@/lib/api-auth", () => ({ serviceClient: () => client, requireOwner: async () => ({ orgId: "o", userId: "u", role: "owner" }) }));
jest.mock("@/lib/portal-session", () => ({ verifySession: () => ({ customer_id: "c", org_id: "o" }), PORTAL_COOKIE_NAME: "p" }));

import { NextRequest } from "next/server";
import { gunzipSync } from "zlib";
import { chunks, readAll, readByIds } from "@/lib/big-reads";

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const many = (n: number, make: (i: number) => Row) => Array.from({ length: n }, (_, i) => ({ id: uuid(i), org_id: "o", ...make(i) }));
beforeEach(() => { DB.tables = {}; DB.refused = 0; DB.reads = 0; DB.fail = ""; });

describe("the helper", () => {
  test("readAll returns every row, once, past 1,000", async () => {
    DB.tables.t = many(2300, () => ({}));
    const r = await readAll<Row>((a, b) => (client.from("t") as never as { range: (a: number, b: number) => never }).range(a, b));
    expect(r.error).toBeNull();
    expect(new Set(r.data.map((x) => x.id)).size).toBe(2300);
    expect(r.data).toHaveLength(2300);
  });
  test("a failed page is an error, never a short list", async () => {
    let n = 0;
    const r = await readAll<number>(async () => (++n === 1 ? { data: Array(1000).fill(1), error: null } : { data: null, error: { message: "down" } }));
    expect(r).toEqual({ data: [], error: { message: "down" } });
  });
  test("readByIds splits a list too long for one address", async () => {
    DB.tables.jobs = many(1500, () => ({}));
    const ids = DB.tables.jobs.map((j) => j.id as string);
    expect((await (client.from("jobs") as never as { in: (c: string, v: string[]) => Promise<{ error: unknown }> }).in("id", ids)).error).toBeTruthy();
    DB.refused = 0;
    const r = await readByIds<Row>(ids, (part) => (client.from("jobs") as never as { in: (c: string, v: string[]) => never }).in("id", part));
    expect(r.data).toHaveLength(1500);
    expect(DB.refused).toBe(0);
  });
  test("chunks keeps every item", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([], 2)).toEqual([]);
  });
});

describe("customer portal, a customer with 1,200 jobs", () => {
  const open = async () => {
    const { GET } = await import("@/app/api/portal/me/route");
    const r = await GET(new NextRequest("https://x.test/api/portal/me", { headers: { "accept-encoding": "gzip, br" } }));
    const raw = Buffer.from(await r.arrayBuffer());
    const text = (r.headers.get("content-encoding") === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
    return { status: r.status, bytes: raw.length, full: text.length, body: JSON.parse(text) };
  };
  beforeEach(() => {
    DB.tables = {
      customers: [{ id: "c", org_id: "o", name: "Big PM" }], organizations: [{ id: "o", name: "Biz" }],
      jobs: many(1200, (i) => ({ customer_id: "c", created_at: new Date(1.7e12 + i * 1000).toISOString(), status: "paid", rooms: "{}" })),
      receipts: many(1100, (i) => ({ job_id: uuid(i), amount: 5 })),
    };
  });
  test("every job and every receipt comes back", async () => {
    const { status, body } = await open();
    expect(status).toBe(200);
    expect(DB.refused).toBe(0);
    expect(body.jobs).toHaveLength(1200);
    expect(body.jobs[0].id).toBe(uuid(1199)); // newest first, as before
    expect(body.receipts).toHaveLength(1100);
  });
  test("a job list that couldn't be read is an error, not an empty portal", async () => {
    DB.fail = "jobs";
    expect((await open()).status).toBe(500);
  });
  test("a page over Vercel's 4.5 MB answer limit is sent compressed", async () => {
    const rooms = JSON.stringify({ rooms: [{ name: "Kitchen", items: Array.from({ length: 40 }, (_, i) => ({ id: String(i), detail: `Line ${i}: patch, prime and paint wall, two coats, caulk trim`, laborHrs: 1, materials: [] })) }] });
    for (const j of DB.tables.jobs) j.rooms = rooms;
    const { full, bytes, body } = await open();
    expect(full).toBeGreaterThan(4_500_000);
    expect(bytes).toBeLessThan(4_500_000);
    expect(body.jobs).toHaveLength(1200);
  });
});

describe("money and calendar reads", () => {
  test("refunds: 700 refunded jobs still come off revenue", async () => {
    DB.tables = {
      jobs: many(700, () => ({ total: 100 })),
      payments: [
        ...many(700, (i) => ({ job_id: uuid(i), kind: "refund", amount: -20 })),
        ...Array.from({ length: 700 }, (_, i) => ({ id: uuid(5000 + i), org_id: "o", job_id: uuid(i), kind: "full", amount: 100 })),
      ],
    };
    const { GET } = await import("@/app/api/financials/refunds/route");
    const r = await GET(new NextRequest("https://x.test/api/financials/refunds"));
    expect(r.status).toBe(200);
    expect(Object.keys((await r.json()).refunds)).toHaveLength(700);
  });

  test("online booking still offers times when 700 jobs are on the calendar", async () => {
    DB.tables = {
      jobs: many(700, () => ({ total_hrs: 4 })),
      schedule: many(1300, (i) => ({ id: i, job_id: uuid(i % 700), sched_date: "2027-01-05", end_date: null, note: "" })),
    };
    const { loadBusyVisits } = await import("@/lib/booking-server");
    expect(await loadBusyVisits(client as never, "o", "2027-01-01", 30)).toHaveLength(1300);
  });

  const feed = async () => {
    const { GET } = await import("@/app/api/calendar/feed/[file]/route");
    return GET(new NextRequest("https://x.test/f"), { params: Promise.resolve({ file: "abcdefghijklmnopqrstuvwxyz.ics" }) });
  };
  const today = new Date().toISOString().slice(0, 10);
  const feedTables = () => ({
    calendar_feeds: [{ token: "abcdefghijklmnopqrstuvwxyz", user_id: "u", org_id: "o", scope: "team" }],
    profiles: [{ id: "u", org_id: "o", name: "Sam", role: "owner", status: "active" }],
    organizations: [{ id: "o", name: "Biz" }],
    jobs: many(700, (i) => ({ client: `Customer ${i}`, total_hrs: 2, archived: false })),
    schedule: many(1200, (i) => ({ id: i, job: "12 Elm", job_id: uuid(i % 700), sched_date: today, end_date: null, note: "" })),
  });
  test("the phone calendar keeps every visit and its customer", async () => {
    DB.tables = feedTables();
    const r = await feed();
    const ics = await r.text();
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1200);
    expect(ics).toContain("Customer 699");
  });
  test("the phone calendar says 'try later' on a failed read (an empty one would wipe the phone)", async () => {
    DB.tables = feedTables();
    DB.fail = "schedule";
    expect((await feed()).status).toBe(503);
    DB.fail = "jobs";
    expect((await feed()).status).toBe(503);
  });

  test("Google Calendar sync sees every link it saved (a missed one is added twice)", async () => {
    DB.tables = { google_calendar_events: Array.from({ length: 1400 }, (_, i) => ({ org_id: "o", schedule_id: 1000 + i, event_id: `e${i}`, etag: "", creed_hash: "" })) };
    const { supabaseStore } = await import("@/lib/gcal/store");
    expect(await supabaseStore(client as never, "o").maps()).toHaveLength(1400);
  });

  test("QuickBooks export holds every payment, not the first 1,000", async () => {
    DB.tables = {
      jobs: many(1200, (i) => ({ client: "Pat", property: "12 Elm", status: "paid", total: 100, archived: false, job_date: "2026-12-01", created_at: "2026-12-01T12:00:00Z", rooms: "{}", customer_id: null })),
      payments: many(1200, (i) => ({ job_id: uuid(i), amount: 100, kind: "full", stripe_session_id: `s${i}`, created_at: "2026-12-02T12:00:00Z" })),
      organizations: [{ id: "o" }],
    };
    const { POST } = await import("@/app/api/export/quickbooks/route");
    const r = await POST(new NextRequest("https://x.test/q", { method: "POST", body: "{}" }));
    expect(r.status).toBe(200);
    const out = (await r.json()) as { payments: string; invoices: string };
    const lines = (s: string) => s.trim().split(/\r?\n/).length - 1; // minus the header
    expect(lines(out.payments)).toBe(1200);
    expect(lines(out.invoices)).toBe(1200);
  });
});

describe("app screens (db.get)", () => {
  test("a table with 1,451 rows loads whole, newest first", async () => {
    const { db } = await import("@/lib/supabase");
    DB.tables.price_corrections = many(1451, (i) => ({ created_at: new Date(1.7e12 + i * 1000).toISOString() }));
    const rows = await db.get<Row>("price_corrections");
    expect(rows).toHaveLength(1451);
    expect(rows[0].id).toBe(uuid(1450));
    expect(rows[1450].id).toBe(uuid(0));
  });
  test("time entries past 1,000 all load", async () => {
    const { db } = await import("@/lib/supabase");
    DB.tables.time_entries = many(1300, (i) => ({ entry_date: "12/1/2026", start_time: new Date(1.7e12 + i * 1000).toISOString() }));
    const rows = await db.get<Row>("time_entries", { org_id: "o" });
    expect(new Set(rows.map((r) => r.id)).size).toBe(1300);
  });
  test("small tables and asked-for limits still cost one read", async () => {
    const { db } = await import("@/lib/supabase");
    DB.tables.customers = many(40, () => ({}));
    DB.tables.pay_history = many(1300, () => ({}));
    await db.get("customers");
    expect(DB.reads).toBe(1);
    expect(await db.get("pay_history", undefined, { limit: 500 })).toHaveLength(500);
    expect(DB.reads).toBe(2);
    // …also after the same table has been read whole.
    expect(await db.get("pay_history")).toHaveLength(1300);
    expect(await db.get("pay_history", undefined, { limit: 500 })).toHaveLength(500);
  });
});

/** A `.limit()` over 1,000 reads as "all of it" but Supabase stops at 1,000. */
test("nothing in src asks for more than 1,000 rows in one read", () => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.name === "__tests__" ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []);
  const bad = walk(path.join(process.cwd(), "src")).flatMap((f) =>
    fs.readFileSync(f, "utf8").split("\n").flatMap((l, i) => {
      const m = l.match(/\.limit\((\d[\d_]*)\)/);
      return m && Number(m[1].replace(/_/g, "")) > 1000 ? [`${path.relative(process.cwd(), f)}:${i + 1}`] : [];
    }));
  expect(bad).toEqual([]);
});
