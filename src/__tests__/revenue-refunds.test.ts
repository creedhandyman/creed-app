/**
 * Goodwill / partial refunds come off revenue (Bernard, 2026-12-05). The
 * amount comes off the job's total; revenue is never recomputed from the
 * recorded payments, so a Stripe deposit + cash marked paid by hand (no
 * payment row) still counts in full, less the refund.
 */
import { jobRevenue, profitSnapshot, refundAdjustments } from "@/lib/financials";
import { readFileSync } from "fs";
import { join } from "path";

const totals = new Map([["deposit-cash", 500], ["overpaid", 500], ["full", 300], ["tidy", 200]]);

describe("refundAdjustments", () => {
  const rows = [
    // $100 Stripe deposit, the other $400 paid in cash and marked paid by hand; $20 goodwill refund.
    { job_id: "deposit-cash", amount: 100, kind: "deposit" },
    { job_id: "deposit-cash", amount: -20, kind: "refund" },
    // Paid $520 on a $500 job, Creed refunded the extra $20, then a $30 goodwill refund.
    { job_id: "overpaid", amount: 520, kind: "payment" },
    { job_id: "overpaid", amount: -20, kind: "refund" },
    { job_id: "overpaid", amount: -30, kind: "refund" },
    // Refunded in full.
    { job_id: "full", amount: 300, kind: "payment" },
    { job_id: "full", amount: -300, kind: "refund" },
    // No refund at all.
    { job_id: "tidy", amount: 200, kind: "payment" },
  ];
  const adj = refundAdjustments(rows, totals);
  it("a goodwill refund comes off the job, even when most of it was paid in unrecorded cash", () => {
    expect(adj["deposit-cash"]).toBe(20);
    expect(jobRevenue({ id: "deposit-cash", total: 500 }, adj)).toBe(480);
  });
  it("sending back an overpayment doesn't reduce revenue; only the goodwill part does", () => {
    expect(adj.overpaid).toBe(30);
  });
  it("a full refund takes the job to $0, never below", () => {
    expect(jobRevenue({ id: "full", total: 300 }, adj)).toBe(0);
  });
  it("jobs without refunds are untouched", () => {
    expect(adj.tidy).toBeUndefined();
    expect(jobRevenue({ id: "tidy", total: 200 }, adj)).toBe(200);
    expect(jobRevenue({ id: "tidy", total: 200 }, null)).toBe(200);
  });
});

describe("profitSnapshot uses it", () => {
  it("earned revenue less refunds", () => {
    const jobs = [
      { id: "a", status: "paid", total: 500, job_date: "2026-12-02" },
      { id: "b", status: "invoiced", total: 200, job_date: "2026-12-03" },
    ] as never;
    const base = { jobs, timeEntries: [], receipts: [], profiles: [], rangeStart: new Date(2026, 11, 1) };
    expect(profitSnapshot(base).completedRevenue).toBe(700);
    expect(profitSnapshot({ ...base, refunds: { a: 50 } }).completedRevenue).toBe(650);
  });
  it("Financials, the dashboard and the Ops hub all pass the refunds", () => {
    const read = (f: string) => readFileSync(join(__dirname, "..", "components", "screens", f), "utf8");
    expect(read("Financials.tsx")).toContain("rangeStart, refunds });");
    expect(read("Dashboard.tsx")).toContain("jobRevenue(j, refunds)");
    expect(read("Operations.tsx")).toContain("rangeStart: monthStart, refunds });");
  });
});
