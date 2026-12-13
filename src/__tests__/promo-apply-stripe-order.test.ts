/**
 * Timed promo codes on a business already trialing in Stripe (burn sweep
 * 2026-12-12): Stripe's trial was pushed out BEFORE the code's use was
 * secured. When the code turned out to be used up (another business
 * redeemed the last use at the same moment, or the insert was refused) the
 * route answered "already used" — but Stripe had already moved the trial,
 * so the business got the free months anyway and Stripe billed later than
 * Creed's own records said.
 */
type Row = Record<string, unknown>;
const S: { redemptions: Row[]; countAfterInsert: number | null; insertError: { message: string } | null; org: Row; deleted: number; orgUpdates: Row[] } = {
  redemptions: [], countAfterInsert: null, insertError: null, org: {}, deleted: 0, orgUpdates: [],
};

jest.mock("@/lib/api-auth", () => ({
  requireOwner: async () => ({ orgId: "o1", userId: "u1" }),
  serviceClient: () => ({
    from: (table: string) => {
      let mode: "select" | "count" | "insert" | "delete" | "update" = "select";
      let payload: Row | null = null;
      const q: Record<string, unknown> = {
        select: (_c: string, opts?: { count?: string }) => { if (opts?.count) mode = "count"; return q; },
        insert: (r: Row) => { mode = "insert"; payload = r; return q; },
        delete: () => { mode = "delete"; return q; },
        update: (r: Row) => { mode = "update"; payload = r; return q; },
        eq: () => q,
        single: async () => ({ data: S.org, error: null }),
        then: (res: (v: unknown) => unknown) => {
          let out: unknown;
          if (table === "organizations" && mode === "update") { S.orgUpdates.push(payload!); out = { error: null }; }
          else if (mode === "insert") {
            if (!S.insertError) S.redemptions.push(payload!);
            out = { error: S.insertError };
          } else if (mode === "count") out = { count: S.countAfterInsert ?? S.redemptions.length, error: null };
          else if (mode === "delete") { S.deleted++; out = { error: null }; }
          else out = { data: [...S.redemptions], error: null };
          return Promise.resolve(out).then(res);
        },
      };
      return q;
    },
  }),
}));

jest.mock("@/lib/promo-timed", () => {
  const actual = jest.requireActual("@/lib/promo-timed");
  return { ...actual, findTimedPromo: () => ({ id: "test-1use", hash: "x", months: 3, maxUses: 1 }) };
});

const stripeUpdates: { id: string; trial_end: number }[] = [];
let stripeFails = false;
jest.mock("stripe", () => ({
  __esModule: true,
  default: class {
    subscriptions = {
      update: async (id: string, p: { trial_end: number }) => {
        if (stripeFails) throw new Error("stripe down");
        stripeUpdates.push({ id, trial_end: p.trial_end });
        return {};
      },
    };
  },
}));

import { POST } from "@/app/api/promo/apply/route";
import { NextRequest } from "next/server";

const apply = () => POST(new NextRequest("https://x.test/api/promo/apply", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "TESTCODE" }),
}));

beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  process.env.PROMO_CODES = "";
  S.redemptions = [];
  S.countAfterInsert = null;
  S.insertError = null;
  S.deleted = 0;
  S.orgUpdates = [];
  S.org = { id: "o1", trial_start: new Date().toISOString(), trial_ends_at: null, subscription_status: "trialing", stripe_subscription_id: "sub_1" };
  stripeUpdates.length = 0;
  stripeFails = false;
});

test("a trialing business gets its Stripe trial moved with the code", async () => {
  const r = await apply();
  expect(r.status).toBe(200);
  expect(stripeUpdates).toHaveLength(1);
  expect(S.orgUpdates).toHaveLength(1);
});

test("the last use taken by another business at the same moment: Stripe's trial is NOT moved", async () => {
  S.countAfterInsert = 2; // someone else's redemption landed too
  const r = await apply();
  expect(r.status).toBe(400);
  expect(S.deleted).toBe(1);
  expect(stripeUpdates).toHaveLength(0);
  expect(S.orgUpdates).toHaveLength(0);
});

test("a refused redemption insert: Stripe's trial is NOT moved", async () => {
  S.insertError = { message: "duplicate key value" };
  const r = await apply();
  expect(r.status).toBe(400);
  expect(stripeUpdates).toHaveLength(0);
});

test("Stripe refusing the trial change gives the code back", async () => {
  stripeFails = true;
  const r = await apply();
  expect(r.status).toBe(502);
  expect(S.orgUpdates).toHaveLength(0);
  // The use was released, so the business can try again.
  expect(S.deleted).toBe(1);
});
