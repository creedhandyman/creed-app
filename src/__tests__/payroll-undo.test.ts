/**
 * A pay run that breaks off halfway must never pay hours twice, and never leave
 * them marked paid in silence. Payroll claims the hours first (paid_at), then
 * writes pay_history; a dropped connection can lose the request OR only its
 * answer, so before anything is undone the run looks at what was really saved.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { runPayrollForUser, settleStuckPay } from "@/lib/payroll-runner";

type Row = Record<string, unknown>;
const LOST = { message: "Load failed" };
type Mode = "ok" | "fails" | "answer lost" | "lands late" | "sent twice" | "own ids";

function fake(opts: { claim?: Mode; history?: Mode; undoFails?: number; silent?: boolean; readsFail?: number; bonusFails?: number; bonusAnswerLost?: number }) {
  const entries: Row[] = [
    { id: "a", user_id: "u1", org_id: "o1", hours: 3, end_time: "12:00", start_time: "09:00", paid_at: null },
    { id: "b", user_id: "u1", org_id: "o1", hours: 1.5, end_time: "15:30", start_time: "14:00", paid_at: null },
  ];
  const history: Row[] = [];
  const payouts: Row[] = [];
  const f = { opts, entries, history, payouts, sb: null as unknown as SupabaseClient };
  let undos = 0;
  const from = (table: string) => {
    let op = "select"; let patch: Row = {}; const eq: Row = {}; let onlyUnpaid = false;
    const run = async () => {
      const o = f.opts;
      if (table === "quest_payouts") {
        if (op === "select") return { data: payouts.filter((h) => Object.entries(eq).every(([k, v]) => h[k] === v)), error: null };
        if ((o.bonusFails ?? 0) > 0) { o.bonusFails!--; return { error: LOST }; }
        payouts.push(patch);
        if ((o.bonusAnswerLost ?? 0) > 0) { o.bonusAnswerLost!--; return { error: LOST }; }
        return { error: null };
      }
      if (op === "select" && (o.readsFail ?? 0) > 0) { o.readsFail!--; return { data: null, error: LOST }; }
      if (table === "pay_history") {
        if (op === "select") return { data: history.filter((h) => Object.entries(eq).every(([k, v]) => h[k] === v)), error: null };
        if (o.history === "lands late") { const row = { ...patch, id: "late" }; setTimeout(() => history.push(row), 1200); return { data: null, error: LOST }; }
        if (o.history === "own ids" && patch.id) return { data: null, error: { code: "22P02", message: "invalid input syntax" } };
        const row = { id: "ph" + (history.length + 1), ...patch };
        if (o.history === "sent twice") { // the browser resends a request whose connection was cut
          history.push(row);
          if (patch.id) return { data: null, error: { code: "23505", message: "duplicate key" } };
        }
        if (o.history !== "fails") history.push(row);
        return o.history && o.history !== "ok" ? { data: null, error: LOST } : { data: { id: row.id }, error: null };
      }
      const hit = entries.filter((e) => (!onlyUnpaid || !e.paid_at) && (!("paid_at" in eq) || e.paid_at === eq.paid_at));
      if (op === "update" && patch.paid_at === null) {
        if (++undos <= (o.undoFails ?? 0)) return { data: null, error: LOST };
        if (o.silent) return { data: [], error: null };
      } else if (op === "update" && o.claim === "fails") return { data: null, error: LOST };
      if (op === "update") hit.forEach((e) => Object.assign(e, patch));
      if (op === "update" && patch.paid_at && o.claim === "answer lost") return { data: null, error: LOST };
      return { data: hit.map((e) => ({ ...e })), error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q, or: () => q, single: () => q,
      eq: (k: string, v: unknown) => { eq[k] = v; return q; },
      is: () => { onlyUnpaid = true; return q; },
      update: (p: Row) => { op = "update"; patch = p; return q; },
      insert: (p: Row) => { op = "insert"; patch = p; return q; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
    };
    return q;
  };
  f.sb = { from } as unknown as SupabaseClient;
  return f;
}

let paidAt = 0;
const run = async (f: ReturnType<typeof fake>) => {
  jest.useFakeTimers();
  try {
    const p = runPayrollForUser({
      supabase: f.sb, orgId: "o1", userId: "u1", userName: "Ann", rate: 20, paidAt: `run-${++paidAt}`,
      approvedBonuses: [{ key: "k", name: "K", bonus: 10 }] as never,
    });
    await jest.advanceTimersByTimeAsync(8000);
    return await p;
  } finally { jest.useRealTimers(); }
};
const settle = (f: ReturnType<typeof fake>, r: Awaited<ReturnType<typeof run>>) => settleStuckPay(f.sb, r.stuck!, [0]);
const paid = (f: ReturnType<typeof fake>) => f.entries.map((e) => !!e.paid_at);

beforeEach(() => { jest.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); });

test("pay record saves: hours stay paid", async () => {
  const f = fake({});
  expect(await run(f)).toMatchObject({ ok: true, entriesPaid: 2, totalPay: 100, payHistoryId: expect.any(String) });
  expect(paid(f)).toEqual([true, true]);
  expect(f.payouts).toHaveLength(1);
});

test("pay record fails: every hour is back to unpaid, nothing reported stuck", async () => {
  const f = fake({ history: "fails" });
  const r = await run(f);
  expect(r.ok).toBe(false);
  expect(r.stuck).toBeUndefined();
  expect(r.error).toContain("back to unpaid");
  expect(paid(f)).toEqual([false, false]);
  expect(f.payouts).toEqual([]);
});

test("only the ANSWER got lost: the person was paid, and isn't paid again", async () => {
  const f = fake({ history: "answer lost" });
  expect(await run(f)).toMatchObject({ ok: true, entriesPaid: 2, payHistoryId: expect.any(String) });
  expect(paid(f)).toEqual([true, true]);
  expect(f.payouts).toHaveLength(1);
  f.opts.history = "ok";
  expect(await run(f)).toMatchObject({ ok: true, skipped: true });
  expect(f.history).toHaveLength(1);
});

test("saved or not? With no way to look, nothing is undone; looking later settles it", async () => {
  const f = fake({ history: "answer lost", readsFail: 3 });
  const r = await run(f);
  expect(r.ok).toBe(false);
  expect(r.error).toContain("Payment History");
  expect(paid(f)).toEqual([true, true]);
  expect(await settle(f, r)).toEqual({ state: "paid", payHistoryId: f.history[0].id });
  expect(f.payouts).toHaveLength(1);
});

test("the undo hits the same short outage: it is tried again and lands", async () => {
  const f = fake({ history: "fails", undoFails: 2 });
  expect((await run(f)).stuck).toBeUndefined();
  expect(paid(f)).toEqual([false, false]);
});

test("the undo keeps failing, or says OK and changes nothing: named, and fixable later", async () => {
  for (const o of [{ undoFails: 3 }, { silent: true }]) {
    const f = fake({ history: "fails", ...o });
    const r = await run(f);
    expect(r.error).toContain("Ann was NOT paid");
    expect(r.error).toContain("4.50 hrs are still marked paid");
    f.opts.silent = false;
    expect(await settle(f, r)).toEqual({ state: "released" });
    expect(paid(f)).toEqual([false, false]);
  }
});

test("a late retry never un-pays hours another run has paid since", async () => {
  const f = fake({ history: "fails", undoFails: 3 });
  const r = await run(f);
  f.entries.forEach((e) => { e.paid_at = null; }); // put back on another phone...
  f.opts.history = "ok";
  await run(f); // ...and paid
  expect(await settle(f, r)).toEqual({ state: "released" });
  expect(paid(f)).toEqual([true, true]);
});

test("the claim's answer gets lost: the run carries on and pays", async () => {
  const f = fake({ claim: "answer lost" });
  expect(await run(f)).toMatchObject({ ok: true, entriesPaid: 2 });
  expect(f.history).toHaveLength(1);
});

test("the claim's answer gets lost and nobody can look: said out loud, fixable later", async () => {
  const f = fake({ claim: "answer lost", readsFail: 2 });
  const r = await run(f);
  expect(r).toMatchObject({ ok: false });
  expect(r.error).toContain("may be marked paid");
  expect(await settle(f, r)).toEqual({ state: "released" });
  expect(paid(f)).toEqual([false, false]);
});

test("the claim never got through: plain failure, nothing to fix", async () => {
  const f = fake({ claim: "fails" });
  const r = await run(f);
  expect(r).toMatchObject({ ok: false });
  expect(r.stuck).toBeUndefined();
});

test("the pay record lands a moment AFTER the connection drops: still not paid twice", async () => {
  const f = fake({ history: "lands late" });
  expect(await run(f)).toMatchObject({ ok: true, payHistoryId: "late" });
  expect(paid(f)).toEqual([true, true]);
  expect(f.history).toHaveLength(1);
});

test("a bonus that was paid is marked as paid, even if the first tries drop", async () => {
  const f = fake({ bonusFails: 2 });
  const r = await run(f);
  expect(r.ok).toBe(true);
  expect(f.payouts).toHaveLength(1);
  expect(r.unmarkedBonuses).toBeUndefined();
});

test("a bonus whose answer got lost isn't written twice", async () => {
  const f = fake({ bonusAnswerLost: 1 });
  await run(f);
  expect(f.payouts).toHaveLength(1);
});

test("a paid bonus that can't be marked is named, or it would be offered and paid again", async () => {
  const f = fake({ bonusFails: 99 });
  expect(await run(f)).toMatchObject({ ok: true, unmarkedBonuses: ["K"] });
});

test("the browser sends the pay record twice: one record, paid once", async () => {
  const f = fake({ history: "sent twice" });
  expect(await run(f)).toMatchObject({ ok: true, entriesPaid: 2, payHistoryId: f.history[0]?.id ?? expect.any(String) });
  expect(f.history).toHaveLength(1);
  expect(paid(f)).toEqual([true, true]);
});

test("a database that insists on its own record numbers still saves the pay", async () => {
  const f = fake({ history: "own ids" });
  expect(await run(f)).toMatchObject({ ok: true, payHistoryId: "ph1" });
  expect(f.history).toHaveLength(1);
});
