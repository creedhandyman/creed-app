/**
 * A pay record that won't save must never leave hours marked paid in silence:
 * payroll claims the hours first (paid_at), then writes pay_history. When that
 * write fails the hours go back to unpaid, and when THAT fails too the result
 * says so (it used to be ignored, so the hours vanished from every later run).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { releaseClaimedEntries, runPayrollForUser } from "@/lib/payroll-runner";

type Row = Record<string, unknown>;

/** In-memory time_entries + pay_history. `undoFails` = how many "mark unpaid"
 *  writes fail; `silent` = they report success but change nothing. */
function fake(opts: { historyFails?: boolean; undoFails?: number; silent?: boolean }) {
  const entries: Row[] = [
    { id: "a", user_id: "u1", org_id: "o1", hours: 3, end_time: "12:00", start_time: "09:00", paid_at: null },
    { id: "b", user_id: "u1", org_id: "o1", hours: 1.5, end_time: "15:30", start_time: "14:00", paid_at: null },
  ];
  const history: Row[] = [];
  let undos = 0;
  const from = (table: string) => {
    let op = "select"; let patch: Row = {}; let ids: string[] | null = null; let onlyPaid = false; let onlyUnpaid = false;
    const run = async () => {
      if (table === "pay_history") {
        if (opts.historyFails) return { data: null, error: { message: "connection lost" } };
        history.push(patch); return { data: { id: "ph1" }, error: null };
      }
      const hit = entries.filter((e) => (!ids || ids.includes(e.id as string)) && (!onlyPaid || e.paid_at) && (!onlyUnpaid || !e.paid_at));
      if (op === "update") {
        if (patch.paid_at === null) {
          undos += 1;
          if (undos <= (opts.undoFails ?? 0)) return { data: null, error: { message: "connection lost" } };
          if (opts.silent) return { data: [], error: null };
        }
        hit.forEach((e) => Object.assign(e, patch));
      }
      return { data: hit.map((e) => ({ ...e })), error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q, eq: () => q, or: () => q, single: () => q,
      is: () => { onlyUnpaid = true; return q; },
      not: () => { onlyPaid = true; return q; },
      in: (_c: string, v: string[]) => { ids = v; return q; },
      update: (p: Row) => { op = "update"; patch = p; return q; },
      insert: (p: Row) => { op = "insert"; patch = p; return q; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
    };
    return q;
  };
  return { sb: { from } as unknown as SupabaseClient, entries, history, undos: () => undos };
}

const run = async (f: ReturnType<typeof fake>) => {
  jest.useFakeTimers();
  try {
    const p = runPayrollForUser({ supabase: f.sb, orgId: "o1", userId: "u1", userName: "Ann", rate: 20 });
    await jest.advanceTimersByTimeAsync(5000);
    return await p;
  } finally { jest.useRealTimers(); }
};

beforeEach(() => { jest.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); });

test("pay record saves: hours stay paid", async () => {
  const f = fake({});
  const r = await run(f);
  expect(r).toMatchObject({ ok: true, entriesPaid: 2, totalPay: 90 });
  expect(f.entries.every((e) => e.paid_at)).toBe(true);
});

test("pay record fails: every hour is back to unpaid, nothing reported stuck", async () => {
  const f = fake({ historyFails: true });
  const r = await run(f);
  expect(r.ok).toBe(false);
  expect(r.stuckEntryIds).toBeUndefined();
  expect(r.error).toContain("back to unpaid");
  expect(f.entries.every((e) => e.paid_at === null)).toBe(true);
});

test("the undo hits the same short outage: it is tried again and lands", async () => {
  const f = fake({ historyFails: true, undoFails: 2 });
  const r = await run(f);
  expect(r.stuckEntryIds).toBeUndefined();
  expect(f.undos()).toBe(3);
  expect(f.entries.every((e) => e.paid_at === null)).toBe(true);
});

test("the undo keeps failing: the result names the person and the hours", async () => {
  const f = fake({ historyFails: true, undoFails: 99 });
  const r = await run(f);
  expect(r.ok).toBe(false);
  expect(r.stuckEntryIds).toEqual(["a", "b"]);
  expect(r.error).toContain("Ann was NOT paid");
  expect(r.error).toContain("4.50 hrs are still marked paid");
});

test("an undo that says OK but changed nothing is still reported", async () => {
  const f = fake({ historyFails: true, silent: true });
  expect((await run(f)).stuckEntryIds).toEqual(["a", "b"]);
});

test("a later retry can put them back", async () => {
  const f = fake({ historyFails: true, undoFails: 3 });
  const r = await run(f);
  expect(r.stuckEntryIds).toHaveLength(2);
  expect(await releaseClaimedEntries(f.sb, r.stuckEntryIds!)).toEqual([]);
  expect(f.entries.every((e) => e.paid_at === null)).toBe(true);
});
