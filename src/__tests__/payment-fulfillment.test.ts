import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

jest.mock("@/lib/notify-server", () => ({ notifyJobPaid: jest.fn(async () => {}) }));

import { notifyJobPaid } from "@/lib/notify-server";
import {
  fulfillJobPayment,
  paymentFromCheckoutSession,
  isBankPaymentPending,
  recordJobRefund,
  refundJobShareCents,
  ownExcess,
} from "@/lib/payment-fulfillment";

// ── A tiny in-memory stand-in for the supabase-js query builder ─────────────
type Row = Record<string, unknown>;
interface FakeOpts {
  missingTables?: string[];      // relation does not exist
  missingColumns?: string[];     // jobs column does not exist (select/update)
  throwOn?: string[];            // any query on this table rejects
  failInsert?: string[];         // inserts into this table return a (non-duplicate) error
  failSelect?: string[];         // selects on this table return a transient error
}
interface Call { table: string; op: string; payload?: unknown; filters: [string, string, unknown][] }

function fakeDb(seed: Record<string, Row[]>, opts: FakeOpts = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) tables[k] = v.map((r) => ({ ...r }));
  const calls: Call[] = [];
  let n = 0;

  function from(table: string) {
    let op = "select";
    let cols = "*";
    let payload: Row | undefined;
    let onConflict: string | undefined;
    const filters: [string, string, unknown][] = [];
    let lim: number | undefined;
    let mode: "many" | "one" | "single" = "many";
    const rows = () => (tables[table] ||= []);
    const match = (r: Row) => filters.every(([k, c, v]) => (k === "eq" ? r[c] === v : r[c] !== v));
    const missingCol = (keys: string[]) => keys.find((k) => opts.missingColumns?.includes(k));

    function run(): { data: unknown; error: { code?: string; message: string } | null } {
      calls.push({ table, op, payload, filters: [...filters] });
      if (opts.throwOn?.includes(table)) throw new Error(`boom on ${table}`);
      if (op === "select" && opts.failSelect?.includes(table)) {
        return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      if (opts.missingTables?.includes(table)) {
        return { data: null, error: { code: "42P01", message: `relation "${table}" does not exist` } };
      }
      if (op === "insert") {
        const r = payload!;
        if (opts.failInsert?.includes(table)) {
          return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
        }
        if (table === "payments" && rows().some((x) => x.stripe_session_id === r.stripe_session_id)) {
          return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        }
        rows().push({ id: `row${++n}`, ...r });
        return { data: null, error: null };
      }
      if (op === "upsert") {
        const key = onConflict!;
        const i = rows().findIndex((x) => x[key] === payload![key]);
        if (i >= 0) rows()[i] = { ...rows()[i], ...payload };
        else rows().push({ id: `row${++n}`, ...payload });
        return { data: null, error: null };
      }
      if (op === "update") {
        const bad = table === "jobs" && missingCol(Object.keys(payload!));
        if (bad) return { data: null, error: { message: `column jobs.${bad} does not exist` } };
        rows().filter(match).forEach((r) => Object.assign(r, payload));
        return { data: null, error: null };
      }
      const bad = table === "jobs" && missingCol(cols.split(",").map((c) => c.trim()));
      if (bad) return { data: null, error: { message: `column jobs.${bad} does not exist` } };
      let out = rows().filter(match);
      if (lim !== undefined) out = out.slice(0, lim);
      if (mode === "many") return { data: out, error: null };
      if (mode === "single" && out.length !== 1) return { data: null, error: { message: "no rows" } };
      return { data: out[0] ?? null, error: null };
    }

    const b = {
      select(c?: string) { if (c) cols = c; return b; },
      insert(r: Row) { op = "insert"; payload = r; return b; },
      upsert(r: Row, o: { onConflict: string }) { op = "upsert"; payload = r; onConflict = o.onConflict; return b; },
      update(p: Row) { op = "update"; payload = p; return b; },
      eq(c: string, v: unknown) { filters.push(["eq", c, v]); return b; },
      neq(c: string, v: unknown) { filters.push(["neq", c, v]); return b; },
      limit(x: number) { lim = x; return b; },
      maybeSingle() { mode = "one"; return b; },
      single() { mode = "single"; return b; },
      then<T>(res: (v: ReturnType<typeof run>) => T, rej?: (e: unknown) => T) {
        return new Promise<ReturnType<typeof run>>((ok) => ok(run())).then(res, rej);
      },
    };
    return b;
  }
  return { db: { from } as unknown as SupabaseClient, tables, calls };
}

const notify = notifyJobPaid as jest.Mock;
const JOB = "11111111-1111-4111-8111-111111111111";
const ORG = "org-a";
const job = (over: Row = {}): Row => ({
  id: JOB, org_id: ORG, total: 1000, platform_fee_cents: 0, paid_at: null, status: "invoiced", ...over,
});
const charge = (sessionId: string, paidNow: number, over: Partial<Parameters<typeof fulfillJobPayment>[1]> = {}) => ({
  jobId: JOB, expectOrgId: ORG, sessionId, paymentIntentId: `pi_${sessionId}`, paidNow,
  platformFeeCents: 50, kind: "payment", source: "test", ...over,
});

beforeEach(() => notify.mockClear());

test("deposit records but doesn't settle; replay is a no-op; balance settles + asks for a review", async () => {
  const { db, tables } = fakeDb({ jobs: [job()], organizations: [{ id: ORG }] });

  const dep = await fulfillJobPayment(db, charge("cs_dep", 500, { kind: "deposit" }));
  expect(dep.ok && dep.result).toMatchObject({ amountPaid: 500, balance: 500, fullyPaid: false, alreadyRecorded: false });
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 500, status: "invoiced", stripe_payment_intent_id: "pi_cs_dep" });
  expect(tables.review_requests ?? []).toHaveLength(0);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][1]).toMatchObject({ jobId: JOB, orgId: ORG, paidNow: 500, amountPaid: 500, fullyPaid: false });

  // The webhook + redirect both fulfil the same session: second call alerts nobody.
  const again = await fulfillJobPayment(db, charge("cs_dep", 500));
  expect(again.ok && again.result).toMatchObject({ amountPaid: 500, alreadyRecorded: true, fullyPaid: false });
  expect(tables.payments).toHaveLength(1);
  expect(notify).toHaveBeenCalledTimes(1);

  const bal = await fulfillJobPayment(db, charge("cs_bal", 500, { kind: "balance" }));
  expect(bal.ok && bal.result).toMatchObject({ amountPaid: 1000, balance: 0, fullyPaid: true });
  expect(tables.jobs[0]).toMatchObject({ status: "paid", amount_paid: 1000, platform_fee_cents: 100 });
  expect(tables.jobs[0].paid_at).toBeTruthy();
  expect(tables.review_requests).toHaveLength(1);
  expect(notify).toHaveBeenCalledTimes(2);
});

test("unknown job / other org's job: nothing recorded, nobody alerted", async () => {
  const { db, tables } = fakeDb({ jobs: [job()] });
  expect(await fulfillJobPayment(db, charge("cs_x", 100, { jobId: "nope" }))).toEqual({ ok: false, reason: "job_not_found" });
  expect(await fulfillJobPayment(db, charge("cs_x", 100, { expectOrgId: "org-b" }))).toEqual({ ok: false, reason: "org_mismatch" });
  expect(tables.payments ?? []).toHaveLength(0);
  expect(notify).not.toHaveBeenCalled();
  // No org on the session (older checkouts) = not checked.
  const ok = await fulfillJobPayment(db, charge("cs_y", 100, { expectOrgId: null }));
  expect(ok.ok).toBe(true);
});

test("manual (cash) payment alerts owners once per ref and honours skipReview", async () => {
  const { db, tables } = fakeDb({ jobs: [job({ stripe_payment_intent_id: "pi_card" })] });
  const cash = charge("manual_abc", 1000, { paymentIntentId: null, platformFeeCents: 0, kind: "cash", skipReview: true });
  const r = await fulfillJobPayment(db, cash);
  expect(r.ok && r.result.fullyPaid).toBe(true);
  expect(tables.review_requests ?? []).toHaveLength(0);
  // A cash payment never wipes the card payment's intent id (refunds need it).
  expect(tables.jobs[0].stripe_payment_intent_id).toBe("pi_card");
  expect(notify).toHaveBeenCalledTimes(1);
  await fulfillJobPayment(db, cash); // double tap
  expect(notify).toHaveBeenCalledTimes(1);
});

test("manual payment alert skips the recorder; notify:false sends none", async () => {
  const { db } = fakeDb({ jobs: [job()] });
  await fulfillJobPayment(db, charge("manual_one", 400, { paymentIntentId: null, kind: "cash", notify: { excludeUserId: "u_owner" } }));
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][1]).toMatchObject({ excludeUserId: "u_owner" });
  await fulfillJobPayment(db, charge("manual_two", 400, { paymentIntentId: null, kind: "cash", notify: false }));
  expect(notify).toHaveBeenCalledTimes(1);
});

test("a failing review-request schedule is logged and never fails the payment", async () => {
  const err = jest.spyOn(console, "error").mockImplementation(() => {});
  const { db, tables } = fakeDb({ jobs: [job()] }, { throwOn: ["review_requests"] });
  const r = await fulfillJobPayment(db, charge("cs_full", 1000));
  expect(r.ok && r.result.fullyPaid).toBe(true);
  expect(tables.jobs[0].status).toBe("paid");
  expect(err).toHaveBeenCalledWith("[test] review-request schedule failed:", expect.any(Error));
  expect(notify).toHaveBeenCalledTimes(1);
  err.mockRestore();
});

test("pre-migration (no payments table, no amount_paid column): a lone deposit doesn't mark paid, a full charge does", async () => {
  const opts = { missingTables: ["payments"], missingColumns: ["amount_paid"] };
  const a = fakeDb({ jobs: [job()] }, opts);
  const dep = await fulfillJobPayment(a.db, charge("cs_d", 500));
  expect(dep.ok && dep.result).toMatchObject({ amountPaid: 500, fullyPaid: false });
  expect(a.tables.jobs[0].status).toBe("invoiced");

  const b = fakeDb({ jobs: [job()] }, opts);
  const full = await fulfillJobPayment(b.db, charge("cs_f", 1000));
  expect(full.ok && full.result.fullyPaid).toBe(true);
  expect(b.tables.jobs[0].status).toBe("paid");
  expect(b.tables.jobs[0].amount_paid).toBeUndefined();
});

test("a ledger insert that fails (not a duplicate, not pre-migration) throws so the webhook retries — and doesn't wipe a deposit", async () => {
  const { db, tables } = fakeDb(
    { jobs: [job({ amount_paid: 500 })], payments: [{ job_id: JOB, amount: 500, stripe_session_id: "cs_dep" }] },
    { failInsert: ["payments"] },
  );
  await expect(fulfillJobPayment(db, charge("cs_bal", 500))).rejects.toThrow(/ledger insert failed/);
  // Nothing written over the earlier deposit, nobody told it was paid.
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 500, status: "invoiced" });
  expect(notify).not.toHaveBeenCalled();
});

test("overpayment: two checkout pages both paid → the extra on the second card charge is refunded once", async () => {
  const { db, tables } = fakeDb({ jobs: [job()] });
  const refundExcess = jest.fn(async () => true);

  // Phone page: 50% deposit. Computer page (opened before the deposit landed): full $1,000.
  await fulfillJobPayment(db, charge("cs_phone", 500, { kind: "deposit", refundExcess }));
  expect(refundExcess).not.toHaveBeenCalled();
  const second = await fulfillJobPayment(db, charge("cs_computer", 1000, { refundExcess }));

  expect(refundExcess).toHaveBeenCalledTimes(1);
  expect(refundExcess).toHaveBeenCalledWith({
    paymentIntentId: "pi_cs_computer", amountCents: 50000, idempotencyKey: "overpay_cs_computer", jobId: JOB,
  });
  expect(second.ok && second.result).toMatchObject({ amountPaid: 1500, fullyPaid: true, refundedExcess: 500 });
  expect(tables.jobs[0].status).toBe("paid");
  expect(notify.mock.calls[1][1]).toMatchObject({ paidNow: 1000, overpaid: 500, refunded: 500 });

  // The webhook replaying the same session refunds nothing more.
  await fulfillJobPayment(db, charge("cs_computer", 1000, { refundExcess }));
  expect(refundExcess).toHaveBeenCalledTimes(1);
});

test("overpayment refund never exceeds this charge, skips manual payments, and a failed refund still alerts the owner", async () => {
  const err = jest.spyOn(console, "error").mockImplementation(() => {});
  // Cash logged for the full $1,000 while the customer was mid-checkout for $300.
  const a = fakeDb({ jobs: [job()] });
  const refundExcess = jest.fn(async () => true);
  await fulfillJobPayment(a.db, charge("manual_cash", 1000, { paymentIntentId: null, kind: "cash", refundExcess }));
  expect(refundExcess).not.toHaveBeenCalled(); // manual: never refunded through Stripe
  await fulfillJobPayment(a.db, charge("cs_late", 300, { refundExcess }));
  expect(refundExcess).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 30000 }));

  // Refund call fails → payment still recorded; alert says "please refund".
  notify.mockClear();
  const b = fakeDb({ jobs: [job({ amount_paid: 1000 })], payments: [{ job_id: JOB, amount: 1000, stripe_session_id: "cs_first" }] });
  const failing = jest.fn(async () => { throw new Error("stripe down"); });
  const r = await fulfillJobPayment(b.db, charge("cs_again", 1000, { refundExcess: failing }));
  expect(r.ok && r.result).toMatchObject({ amountPaid: 2000, refundedExcess: 0 });
  expect(notify.mock.calls[0][1]).toMatchObject({ overpaid: 1000, refunded: 0 });
  expect(err).toHaveBeenCalledWith("[test] overpayment refund failed:", expect.any(Error));
  err.mockRestore();
});

test("paymentFromCheckoutSession reads amount, intent, fee and kind", () => {
  const s = {
    id: "cs_1", amount_total: 12345, payment_intent: { id: "pi_9" },
    metadata: { job_id: JOB, org_id: ORG, platform_fee_cents: "62", kind: "deposit" },
  } as unknown as Stripe.Checkout.Session;
  expect(paymentFromCheckoutSession(s)).toEqual({
    jobId: JOB, orgId: ORG, sessionId: "cs_1", paymentIntentId: "pi_9",
    paidNow: 123.45, platformFeeCents: 62, kind: "deposit", tipCents: 0,
  });
  const old = { id: "cs_2", amount_total: null, payment_intent: "pi_s", metadata: { amount_cents: "5000", platform_fee_cents: "-3" } } as unknown as Stripe.Checkout.Session;
  expect(paymentFromCheckoutSession(old)).toMatchObject({
    jobId: null, orgId: null, paymentIntentId: "pi_s", paidNow: 50, platformFeeCents: 0, kind: "payment",
  });
});

// ── Refunds ─────────────────────────────────────────────────────────────────

function paidJobDb(opts?: FakeOpts) {
  return fakeDb({
    jobs: [job({ status: "paid", paid_at: "2026-10-01T00:00:00Z", amount_paid: 1000, platform_fee_cents: 100 })],
    payments: [
      { id: "p1", org_id: ORG, job_id: JOB, amount: 400, kind: "deposit", stripe_session_id: "cs_a", stripe_payment_intent_id: "pi_a", platform_fee_cents: 40 },
      { id: "p2", org_id: ORG, job_id: JOB, amount: 600, kind: "balance", stripe_session_id: "cs_b", stripe_payment_intent_id: "pi_b", platform_fee_cents: 60 },
    ],
  }, opts);
}

test("partial refund of the deposit: fee prorated, job STAYS paid (goodwill, no reminders), org-scoped, idempotent", async () => {
  const { db, tables, calls } = paidJobDb();
  const r = await recordJobRefund(db, { paymentIntentId: "pi_a", chargeCents: 40000, refundedCents: 10000, fullyRefunded: false });
  expect(r).toEqual({ ok: true, jobId: JOB, orgId: ORG, amountPaid: 900, reverted: false });
  expect(tables.payments.find((p) => p.id === "p1")!.platform_fee_cents).toBe(30);
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 900, status: "paid", platform_fee_cents: 90 });
  // Every jobs read/write carries the org filter.
  for (const c of calls.filter((c) => c.table === "jobs")) {
    expect(c.filters).toContainEqual(["eq", "org_id", ORG]);
  }

  // Webhook retry, then the rest refunded: still ONE refund row, cumulative.
  await recordJobRefund(db, { paymentIntentId: "pi_a", chargeCents: 40000, refundedCents: 10000, fullyRefunded: false, originalFeeCents: 40 });
  // A resent event prorates from the ORIGINAL fee, not the already-cut one.
  expect(tables.payments.find((p) => p.id === "p1")!.platform_fee_cents).toBe(30);
  await recordJobRefund(db, { paymentIntentId: "pi_a", chargeCents: 40000, refundedCents: 20000, fullyRefunded: false, originalFeeCents: 40 });
  expect(tables.payments.find((p) => p.id === "p1")!.platform_fee_cents).toBe(20);
  await recordJobRefund(db, { paymentIntentId: "pi_a", chargeCents: 40000, refundedCents: 40000, fullyRefunded: true });
  const refunds = tables.payments.filter((p) => p.kind === "refund");
  expect(refunds).toHaveLength(1);
  expect(refunds[0].amount).toBe(-400);
  // The deposit charge refunded in full: now the job reopens.
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 600, platform_fee_cents: 60, status: "invoiced", paid_at: null });
});

test("refund leaves a still-covered job paid; pre-migration column still flips status", async () => {
  const a = fakeDb({
    jobs: [job({ status: "paid", total: 500 })],
    payments: [{ id: "p1", org_id: ORG, job_id: JOB, amount: 600, kind: "payment", stripe_session_id: "cs", stripe_payment_intent_id: "pi_1", platform_fee_cents: 0 }],
  });
  const kept = await recordJobRefund(a.db, { paymentIntentId: "pi_1", chargeCents: 60000, refundedCents: 5000, fullyRefunded: false });
  expect(kept).toMatchObject({ ok: true, reverted: false, amountPaid: 550 });
  expect(a.tables.jobs[0].status).toBe("paid");

  const b = paidJobDb({ missingColumns: ["amount_paid"] });
  const r = await recordJobRefund(b.db, { paymentIntentId: "pi_b", chargeCents: 60000, refundedCents: 60000, fullyRefunded: true });
  expect(r).toMatchObject({ ok: true, reverted: true });
  expect(b.tables.jobs[0]).toMatchObject({ status: "invoiced", paid_at: null });
});

test("legacy refund (no ledger row) prorates the job's own fee by org; unknown intent is skipped", async () => {
  const { db, tables } = fakeDb({
    jobs: [job({ status: "paid", stripe_payment_intent_id: "pi_old", platform_fee_cents: 80 })],
    payments: [],
  });
  const r = await recordJobRefund(db, { paymentIntentId: "pi_old", chargeCents: 100000, refundedCents: 25000, fullyRefunded: false });
  expect(r).toMatchObject({ ok: true, jobId: JOB, orgId: ORG });
  expect(tables.jobs[0].platform_fee_cents).toBe(60);
  expect(await recordJobRefund(db, { paymentIntentId: "pi_none", chargeCents: 1, refundedCents: 1, fullyRefunded: true }))
    .toEqual({ ok: false, reason: "no_job" });
});

// ── Tips ────────────────────────────────────────────────────────────────────

test("a tip comes off Stripe's total so it never pays down the job", () => {
  const s = {
    id: "cs_t", amount_total: 115000, payment_intent: "pi_t",
    metadata: { job_id: JOB, org_id: ORG, platform_fee_cents: "500", amount_cents: "100000", tip_cents: "15000", kind: "balance" },
  } as unknown as Stripe.Checkout.Session;
  expect(paymentFromCheckoutSession(s)).toMatchObject({ paidNow: 1000, tipCents: 15000, platformFeeCents: 500 });
  // No amount_total (old session): the job part from the metadata, tip already apart.
  const old = { ...s, amount_total: null } as unknown as Stripe.Checkout.Session;
  expect(paymentFromCheckoutSession(old)).toMatchObject({ paidNow: 1000, tipCents: 15000 });
});

test("a tipped final payment settles the job and stores the tip apart", async () => {
  const { db, tables } = fakeDb({ jobs: [job({ amount_paid: 0 })], payments: [] });
  await fulfillJobPayment(db, charge("cs_tip", 1000, { tipCents: 15000 }));
  const row = tables.payments[0];
  expect(row.amount).toBe(1000);
  expect(row.tip_cents).toBe(15000);
  expect(tables.jobs[0].status).toBe("paid");
});

test("an untipped payment doesn't write tip_cents (works before the migration)", async () => {
  const { db, tables } = fakeDb({ jobs: [job({ amount_paid: 0 })], payments: [] });
  await fulfillJobPayment(db, charge("cs_none", 400));
  expect("tip_cents" in tables.payments[0]).toBe(false);
});

test("a refund the owner makes on a tipped charge comes off the tip first", () => {
  // $1,150 charge with a $150 tip.
  expect(refundJobShareCents(15000, 115000, 15000)).toBe(0);      // just the tip: the job stays paid
  expect(refundJobShareCents(5000, 115000, 15000)).toBe(0);       // part of the tip
  expect(refundJobShareCents(30000, 115000, 15000)).toBe(15000);  // tip, then $150 of the job
  expect(refundJobShareCents(115000, 115000, 15000)).toBe(100000); // everything: exactly the job part
  expect(refundJobShareCents(5000, 115000, 0)).toBe(5000);        // no tip: the whole refund
  expect(refundJobShareCents(-5, 115000, 15000)).toBe(0);
});

test("the automatic overpayment refund is job money even on a tipped charge", () => {
  // $300 of the $1,150 charge was refunded automatically (overpayment).
  expect(refundJobShareCents(30000, 115000, 15000, 30000)).toBe(30000);
  // …then the owner also refunds the $150 tip: nothing more comes off the job.
  expect(refundJobShareCents(45000, 115000, 15000, 30000)).toBe(30000);
  // …then $100 more: that part is job money.
  expect(refundJobShareCents(55000, 115000, 15000, 30000)).toBe(40000);
});

test("refunding only the tip leaves a paid job paid", async () => {
  const { db, tables } = fakeDb({
    jobs: [job({ status: "paid", amount_paid: 1000, paid_at: "2026-11-01T00:00:00Z" })],
    payments: [{ id: "p1", org_id: ORG, job_id: JOB, amount: 1000, kind: "payment", stripe_session_id: "cs_a", stripe_payment_intent_id: "pi_a", platform_fee_cents: 50, tip_cents: 15000 }],
  });
  const asked = jest.fn(async () => 0);
  const r = await recordJobRefund(db, { paymentIntentId: "pi_a", chargeCents: 115000, refundedCents: 15000, fullyRefunded: false, overpaymentRefundedCents: asked });
  expect(asked).toHaveBeenCalledTimes(1); // the charge has a tip, so the refunds are looked up
  expect(r).toMatchObject({ ok: true, amountPaid: 1000, reverted: false });
  expect(tables.jobs[0]).toMatchObject({ status: "paid", amount_paid: 1000 });

  // An untipped charge never asks Stripe.
  const plain = fakeDb({
    jobs: [job({ status: "paid", amount_paid: 1000 })],
    payments: [{ id: "p1", org_id: ORG, job_id: JOB, amount: 1000, kind: "payment", stripe_session_id: "cs_a", stripe_payment_intent_id: "pi_a", platform_fee_cents: 50 }],
  });
  const never = jest.fn(async () => 0);
  await recordJobRefund(plain.db, { paymentIntentId: "pi_a", chargeCents: 100000, refundedCents: 20000, fullyRefunded: false, overpaymentRefundedCents: never });
  expect(never).not.toHaveBeenCalled();
  expect(plain.tables.jobs[0]).toMatchObject({ status: "paid", amount_paid: 800 }); // partial = goodwill
});

// ── Two charges landing together ────────────────────────────────────────────

test("two cards at once: paid-to-date ends at the ledger's sum, whichever write lands last", async () => {
  const { db, tables } = fakeDb({ jobs: [job()] });
  // Card B's row lands in the ledger just after card A summed it (A read
  // $400) and before A writes: A's write would leave paid-to-date at $400.
  const realFrom = (db as unknown as { from: (t: string) => unknown }).from;
  let sums = 0;
  (db as unknown as { from: (t: string) => unknown }).from = (table: string) => {
    const b = realFrom(table) as { select: (c?: string) => unknown; then: unknown };
    if (table === "payments") {
      const sel = b.select.bind(b);
      b.select = (c?: string) => {
        const out = sel(c);
        if (c === "*" && ++sums === 1) {
          // Slip card B in right after A's first SUM is taken.
          const then = (out as { then: (res: (v: unknown) => unknown) => unknown }).then.bind(out);
          (out as { then: unknown }).then = (res: (v: unknown) => unknown) => then((v: unknown) => {
            tables.payments.push({ id: "rowB", org_id: ORG, job_id: JOB, amount: 600, kind: "payment", stripe_session_id: "cs_b", stripe_payment_intent_id: "pi_cs_b", platform_fee_cents: 50 });
            return res(v);
          });
        }
        return out;
      };
    }
    return b;
  };
  const r = await fulfillJobPayment(db, charge("cs_a", 400, { kind: "deposit" }));
  expect(r.ok && r.result).toMatchObject({ amountPaid: 1000, fullyPaid: true });
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 1000, status: "paid" });
});

test("two cards at once, both for the full amount: only the later charge is refunded", async () => {
  const refundExcess = jest.fn(async () => true);
  // Both rows are already in the ledger when each call sums it (the worst
  // case: before, each saw "over by $1,000" and each refunded $1,000).
  const { db } = fakeDb({
    jobs: [job()],
    payments: [
      { id: "a", org_id: ORG, job_id: JOB, amount: 1000, kind: "payment", stripe_session_id: "cs_a", stripe_payment_intent_id: "pi_cs_a", platform_fee_cents: 50, created_at: "2026-11-14T18:00:00.100000+00:00" },
      { id: "b", org_id: ORG, job_id: JOB, amount: 1000, kind: "payment", stripe_session_id: "cs_b", stripe_payment_intent_id: "pi_cs_b", platform_fee_cents: 50, created_at: "2026-11-14T18:00:00.200000+00:00" },
    ],
  });
  expect(ownExcess([{ stripe_session_id: "cs_a", amount: 1000 }, { stripe_session_id: "cs_b", amount: 1000 }], "cs_a", 1000, 1000, 2000)).toBe(0);
  expect(ownExcess([{ stripe_session_id: "cs_a", amount: 1000 }, { stripe_session_id: "cs_b", amount: 1000 }], "cs_b", 1000, 1000, 2000)).toBe(1000);
  // A refund already on the books isn't refunded again.
  expect(ownExcess([{ stripe_session_id: "cs_a", amount: 1000 }, { stripe_session_id: "cs_b", amount: 1000 }, { stripe_session_id: "refund_pi", amount: -1000 }], "cs_b", 1000, 1000, 1000)).toBe(0);
  // Ledger unreadable → the whole-job figure, capped at this charge.
  expect(ownExcess(null, "cs_b", 300, 1000, 1500)).toBe(300);
  void db; void refundExcess;
});

// ── Bank transfer still clearing ────────────────────────────────────────────

test("a bank payment is pending only while Stripe shows it processing", () => {
  const sess = (payment_intent: unknown, over: Record<string, unknown> = {}) =>
    ({ status: "complete", payment_status: "unpaid", payment_intent, ...over }) as unknown as Stripe.Checkout.Session;
  expect(isBankPaymentPending(sess({ id: "pi_1", status: "processing" }))).toBe(true);
  // Failed: Stripe sends the intent back for a new payment method.
  expect(isBankPaymentPending(sess({ id: "pi_1", status: "requires_payment_method" }))).toBe(false);
  expect(isBankPaymentPending(sess({ id: "pi_1", status: "canceled" }))).toBe(false);
  expect(isBankPaymentPending(sess("pi_1"))).toBe(true);
  expect(isBankPaymentPending(sess({ id: "pi_1", status: "processing" }, { payment_status: "paid" }))).toBe(false);
  expect(isBankPaymentPending(sess({ id: "pi_1", status: "processing" }, { status: "open" }))).toBe(false);
});

// ── Paid in full BEFORE the work is done (2026-11-11) ───────────────────────
test("paying in full up front records the money but leaves the job in the pipeline", async () => {
  const { db, tables } = fakeDb({ jobs: [job({ status: "scheduled" })], organizations: [{ id: ORG }] });
  const r = await fulfillJobPayment(db, charge("cs_pre", 1000));
  expect(r.ok && r.result).toMatchObject({ amountPaid: 1000, balance: 0, fullyPaid: true, settled: false });
  expect(tables.jobs[0]).toMatchObject({ status: "scheduled", amount_paid: 1000, paid_at: null });
  // No review request for work nobody has done yet.
  expect(tables.review_requests ?? []).toHaveLength(0);
  // The owner still hears the money came in.
  expect(notify).toHaveBeenCalledTimes(1);
});

test("full payment after the work is done settles the job (complete and invoiced)", async () => {
  for (const status of ["complete", "invoiced"]) {
    const { db, tables } = fakeDb({ jobs: [job({ status })], organizations: [{ id: ORG }] });
    const r = await fulfillJobPayment(db, charge(`cs_${status}`, 1000));
    expect(r.ok && r.result).toMatchObject({ fullyPaid: true, settled: true });
    expect(tables.jobs[0].status).toBe("paid");
    expect(tables.review_requests).toHaveLength(1);
  }
});

test("the owner choosing Paid by hand settles a job that was never marked complete", async () => {
  const { db, tables } = fakeDb({ jobs: [job({ status: "active" })], organizations: [{ id: ORG }] });
  const r = await fulfillJobPayment(db, charge("manual_x", 1000, { paymentIntentId: null, forcePaid: true }));
  expect(r.ok && r.result).toMatchObject({ fullyPaid: true, settled: true });
  expect(tables.jobs[0].status).toBe("paid");
  expect(tables.jobs[0].paid_at).toBeTruthy();
});

// ── 2.0 sweep: a failed READ must make Stripe retry, never drop the event ────
test("a transient job read error throws (webhook 5xx → Stripe retries), not job_not_found", async () => {
  const { db, tables } = fakeDb({ jobs: [job()] }, { failSelect: ["jobs"] });
  await expect(fulfillJobPayment(db, charge("cs_blip", 100))).rejects.toThrow(/job read failed/);
  expect(tables.payments ?? []).toHaveLength(0);
});

test("a transient ledger lookup error on a refund throws instead of 'no_job'", async () => {
  const { db } = fakeDb({ jobs: [job({ status: "paid" })], payments: [] }, { failSelect: ["payments"] });
  await expect(recordJobRefund(db, { paymentIntentId: "pi_x", chargeCents: 100, refundedCents: 100, fullyRefunded: true }))
    .rejects.toThrow(/refund lookup failed/);
});
