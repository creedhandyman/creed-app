/**
 * Bank transfers (ACH) through the real Stripe webhook route, against an
 * in-memory Supabase (review of 3c85441, 2026-12-20):
 *  - two transfers on one job, clearing in EITHER order;
 *  - a "started" event that arrives after the transfer already cleared;
 *  - an office save landing between the marker's read and write;
 *  - a job whose blob is too big to send back as a filter: Supabase refuses a
 *    request URL over ~25 KB (measured 2026-12-20: 25,125 chars → 200,
 *    25,250 → 400 "Bad Request"), and PostgREST puts every filter in the URL.
 */
type Row = Record<string, unknown>;
const URL_LIMIT = 25_000;
const DB: { tables: Record<string, Row[]>; beforeUpdate?: () => void } = { tables: {} };

function fakeClient() {
  return {
    from(table: string) {
      let op: "select" | "update" | "insert" = "select";
      let patch: Row = {};
      let ins: Row[] = [];
      const f: [string, string, unknown][] = [];
      const run = async (): Promise<{ data: Row[] | null; error: { message: string } | null }> => {
        const url = new URLSearchParams(f.map(([o, c, v]) => [c, `${o}.${v === null ? "null" : String(v)}`])).toString();
        if (url.length > URL_LIMIT) return { data: null, error: { message: "Bad Request" } };
        const rows = (DB.tables[table] ||= []);
        if (op === "insert") { rows.push(...ins.map((r) => ({ ...r }))); return { data: null, error: null }; }
        if (op === "update" && DB.beforeUpdate) { const h = DB.beforeUpdate; DB.beforeUpdate = undefined; h(); }
        const hit = rows.filter((r) => f.every(([o, c, v]) =>
          o === "eq" ? r[c] === v : o === "is" ? (r[c] ?? null) === v : o === "gte" ? String(r[c] ?? "") >= String(v) : true));
        if (op === "update") hit.forEach((r) => Object.assign(r, patch));
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      const q: Record<string, unknown> = {
        select: () => q, limit: () => q, order: () => q,
        eq: (c: string, v: unknown) => { f.push(["eq", c, v]); return q; },
        is: (c: string, v: unknown) => { f.push(["is", c, v]); return q; },
        gte: (c: string, v: unknown) => { f.push(["gte", c, v]); return q; },
        update: (p: Row) => { op = "update"; patch = p; return q; },
        insert: (r: Row | Row[]) => { op = "insert"; ins = Array.isArray(r) ? r : [r]; return q; },
        maybeSingle: () => run().then((r) => ({ data: r.data?.[0] ?? null, error: r.error })),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
      };
      return q;
    },
  };
}

jest.mock("@supabase/supabase-js", () => ({ createClient: () => fakeClient() }));
jest.mock("stripe", () => ({
  __esModule: true,
  default: class { webhooks = { constructEvent: (body: string) => JSON.parse(body) }; },
}));
jest.mock("@/lib/notify-server", () => ({ resolveRecipients: async () => [], dispatchNotifications: async () => {}, notifyJobPaid: async () => {} }));
// The ledger write itself is payment-fulfillment's (tested elsewhere): here it
// records the row by session id once and adds to amount_paid, like the real one.
jest.mock("@/lib/payment-fulfillment", () => {
  const real = jest.requireActual("@/lib/payment-fulfillment");
  return {
    ...real,
    fulfillJobPayment: async (_sb: unknown, p: { jobId: string; sessionId: string; paidNow: number }) => {
      const pays = (DB.tables.payments ||= []);
      if (pays.some((r) => r.stripe_session_id === p.sessionId)) return;
      pays.push({ id: `p${pays.length + 1}`, job_id: p.jobId, stripe_session_id: p.sessionId, amount: p.paidNow });
      const job = DB.tables.jobs.find((j) => j.id === p.jobId)!;
      job.amount_paid = Math.round(((Number(job.amount_paid) || 0) + p.paidNow) * 100) / 100;
    },
  };
});

process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
process.env.STRIPE_SECRET_KEY = "sk_test";

import { POST } from "@/app/api/stripe/webhook/route";
import { NextRequest } from "next/server";
import { bankClearing, readBankPending } from "@/lib/invoice-reminder";
import { balanceOf } from "@/lib/job-send";

const send = async (type: string, id: string, paid: boolean, cents = 50320) => {
  const event = { type, data: { object: {
    id, metadata: { job_id: "j1", org_id: "o1", kind: "payment" }, amount_total: cents,
    payment_status: paid ? "paid" : "unpaid", payment_intent: `pi_${id}`,
  } } };
  const r = await POST(new NextRequest("https://x.test/api/stripe/webhook", {
    method: "POST", headers: { "stripe-signature": "sig" }, body: JSON.stringify(event),
  }) as never);
  expect(r.status).toBe(200);
};
const started = (id: string, cents?: number) => send("checkout.session.completed", id, false, cents);
const cleared = (id: string, cents?: number) => send("checkout.session.async_payment_succeeded", id, true, cents);
const failed = (id: string, cents?: number) => send("checkout.session.async_payment_failed", id, false, cents);

const job = () => DB.tables.jobs[0];
const state = () => {
  const now = Date.now();
  return { ...balanceOf({ total: job().total as number, amount_paid: job().amount_paid as number, rooms: job().rooms }, now), pendingSince: readBankPending(job().rooms, now) };
};

const smallBlob = JSON.stringify({ rooms: [{ name: "Doors", items: [{ id: "1", detail: "Hang door" }] }] });
// A big quote: 90 lines with notes, like the ~60 prod jobs over the limit.
const bigBlob = JSON.stringify({
  rooms: [{ name: "Whole house", items: Array.from({ length: 90 }, (_, i) => ({
    id: String(i), detail: `Line ${i}: patch, prime & paint wall (2 coats), caulk trim`, comment: "Customer wants \"agreeable gray\" to match hall; move furniture first.",
    laborHrs: 1.5, materials: [{ n: "Spackle, 1 qt", p: 9.98 }],
  })) }],
});

beforeEach(() => {
  DB.beforeUpdate = undefined;
  DB.tables = { jobs: [{ id: "j1", org_id: "o1", property: "12 Elm", client: "Deborah", status: "invoiced", total: 1006.4, amount_paid: 0, rooms: smallBlob }], payments: [], notifications: [] };
});

describe("two bank transfers on one job, through the webhook", () => {
  test("deposit clears first, then the balance", async () => {
    await started("cs_dep");
    await started("cs_bal");
    expect(state()).toMatchObject({ paid: 0, clearing: 1006.4, due: 0 });
    await cleared("cs_dep");
    expect(state()).toMatchObject({ paid: 503.2, clearing: 503.2, due: 0 });
    expect(state().pendingSince).not.toBeNull(); // reminders still held
    await cleared("cs_bal");
    expect(state()).toMatchObject({ paid: 1006.4, clearing: 0, due: 0, pendingSince: null });
    expect(JSON.parse(job().rooms as string).bankPaymentsPending).toBeUndefined();
  });

  test("the balance clears first, then the deposit", async () => {
    await started("cs_dep");
    await started("cs_bal");
    await cleared("cs_bal");
    expect(state()).toMatchObject({ paid: 503.2, clearing: 503.2, due: 0 });
    await cleared("cs_dep");
    expect(state()).toMatchObject({ paid: 1006.4, clearing: 0, due: 0, pendingSince: null });
  });

  test("one fails, the other clears: the failed amount is owed again", async () => {
    await started("cs_dep");
    await started("cs_bal");
    await failed("cs_bal");
    expect(state()).toMatchObject({ paid: 0, clearing: 503.2, due: 503.2 });
    await cleared("cs_dep");
    expect(state()).toMatchObject({ paid: 503.2, clearing: 0, due: 503.2, pendingSince: null });
  });

  test("a resent 'cleared' event records once and leaves the other transfer on its way", async () => {
    await started("cs_dep");
    await started("cs_bal");
    await cleared("cs_dep");
    await cleared("cs_dep");
    expect(DB.tables.payments).toHaveLength(1);
    expect(state()).toMatchObject({ paid: 503.2, clearing: 503.2, due: 0 });
  });

  test("a 'started' event arriving after its transfer cleared doesn't mark it again", async () => {
    await cleared("cs_dep");
    await started("cs_dep");
    expect(state()).toMatchObject({ paid: 503.2, clearing: 0, due: 503.2, pendingSince: null });
  });

  test("an office save between the marker's read and write is kept, and the marker lands", async () => {
    DB.beforeUpdate = () => {
      const b = JSON.parse(job().rooms as string);
      b.jobNotes = "gate code 4411";
      job().rooms = JSON.stringify(b);
    };
    await started("cs_dep");
    const b = JSON.parse(job().rooms as string);
    expect(b.jobNotes).toBe("gate code 4411");
    expect(state().clearing).toBe(503.2);
  });
});

describe("a big job (its blob doesn't fit in a request URL)", () => {
  beforeEach(() => {
    job().rooms = bigBlob;
    expect(new URLSearchParams({ rooms: `eq.${bigBlob}` }).toString().length).toBeGreaterThan(URL_LIMIT);
  });

  test("the 'on its way' marker is saved when the transfer starts", async () => {
    await started("cs_dep");
    expect(state()).toMatchObject({ paid: 0, clearing: 503.2, due: 503.2 });
    expect(JSON.parse(job().rooms as string).rooms[0].items).toHaveLength(90);
  });

  test("and removed when it clears (no money counted twice)", async () => {
    await started("cs_dep");
    await started("cs_bal");
    await cleared("cs_dep");
    expect(state()).toMatchObject({ paid: 503.2, clearing: 503.2, due: 0 });
    await cleared("cs_bal");
    expect(state()).toMatchObject({ paid: 1006.4, clearing: 0, due: 0, pendingSince: null });
  });
});
