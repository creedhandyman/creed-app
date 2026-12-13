/**
 * Card on file: charging the saved card again after the first charge was
 * refunded must really charge it (burn sweep 2026-12-12).
 *
 * The charge's Stripe idempotency key was (job, amount, paid-to-date, card,
 * fee). A full refund puts paid-to-date back where it was, so a second
 * "Charge card" for the same amount inside Stripe's 24 h window reused the
 * key: Stripe handed back the FIRST (refunded) charge, the ledger said
 * "already recorded", and the route answered ok — the owner was told the
 * card was charged when nothing was.
 */
type Row = Record<string, unknown>;
const DB: Record<string, Row[]> = {};

jest.mock("@/lib/api-auth", () => ({
  requireOwner: async () => ({ orgId: "o1", userId: "u1" }),
  serviceClient: () => ({
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const rows = () => (DB[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(res),
      };
      return q;
    },
  }),
}));
jest.mock("@/lib/payments/fee-cap", () => ({ platformFeeFor: async () => 0 }));
jest.mock("@/lib/stripe-refund", () => ({ stripeExcessRefunder: () => async () => false }));

// The ledger, as fulfillJobPayment keeps it: idempotent on the session id,
// paid-to-date = SUM(ledger).
jest.mock("@/lib/payment-fulfillment", () => ({
  fulfillJobPayment: async (_sb: unknown, p: { jobId: string; sessionId: string; paidNow: number }) => {
    const ledger = DB.payments;
    const alreadyRecorded = ledger.some((r) => r.stripe_session_id === p.sessionId);
    if (!alreadyRecorded) ledger.push({ id: `pay${ledger.length + 1}`, job_id: p.jobId, stripe_session_id: p.sessionId, amount: p.paidNow });
    const job = DB.jobs[0];
    job.amount_paid = ledger.reduce((s, r) => s + Number(r.amount), 0);
    const total = Number(job.total);
    return { ok: true, orgId: "o1", result: { amountPaid: job.amount_paid, total, balance: total - Number(job.amount_paid), fullyPaid: Number(job.amount_paid) >= total, settled: false, alreadyRecorded, ownExcess: 0 } };
  },
}));

// Stripe's idempotency: the same key inside 24 h returns the same PaymentIntent.
const charges: { id: string; amount: number }[] = [];
const byKey = new Map<string, { id: string; status: string }>();
jest.mock("stripe", () => ({
  __esModule: true,
  default: class {
    paymentIntents = {
      create: async (params: { amount: number }, opts: { idempotencyKey: string }) => {
        const seen = byKey.get(opts.idempotencyKey);
        if (seen) return seen;
        const pi = { id: `pi_${charges.length + 1}`, status: "succeeded" };
        charges.push({ id: pi.id, amount: params.amount });
        byKey.set(opts.idempotencyKey, pi);
        return pi;
      },
      cancel: async () => ({}),
    };
  },
}));

import { POST } from "@/app/api/payments/charge-saved/route";
import { NextRequest } from "next/server";

const JOB = "11111111-2222-3333-4444-555555555555";
const charge = () => POST(new NextRequest("https://x.test/api/payments/charge-saved", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: JOB }),
}));

beforeEach(() => {
  charges.length = 0;
  byKey.clear();
  DB.jobs = [{ id: JOB, org_id: "o1", total: 100, amount_paid: 0, property: "12 Elm", client: "Pat", customer_id: "c1", status: "invoiced", rooms: "{}" }];
  DB.organizations = [{ id: "o1", card_on_file_enabled: true, name: "Creed", stripe_account_id: "acct_1", subscription_plan: "solo" }];
  DB.customers = [{ id: "c1", org_id: "o1", stripe_customer_id: "cus_1", card_payment_method_id: "pm_1" }];
  DB.payments = [];
});

test("a double tap still charges once", async () => {
  expect((await charge()).status).toBe(200);
  // Pretend the save failed: the ledger doesn't have it yet, so the retry
  // must find the SAME charge, not make a new one.
  DB.payments = [];
  DB.jobs[0].amount_paid = 0;
  expect((await charge()).status).toBe(200);
  expect(charges).toHaveLength(1);
});

test("charging again after the first charge was refunded really charges the card", async () => {
  expect((await charge()).status).toBe(200);
  expect(charges).toHaveLength(1);
  // The owner refunds it in full (charge.refunded writes the negative row).
  DB.payments.push({ id: "pay2", job_id: JOB, stripe_session_id: "refund_pi_1", amount: -100, kind: "refund" });
  DB.jobs[0].amount_paid = 0;

  const r = await charge();
  expect(r.status).toBe(200);
  expect(charges).toHaveLength(2);
  expect(DB.jobs[0].amount_paid).toBe(100);
});
