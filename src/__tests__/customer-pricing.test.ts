// lead-draft pulls in the Supabase clients, which throw without env vars.
jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/lib/api-auth", () => ({ serviceClient: jest.fn() }));
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn() }));

import {
  customerPricingFrom, loadCustomerPricing, orgForCustomer, readCustomerPricing, readRateValue,
} from "@/lib/customer-pricing";
import { pricingInputs, rateForRoom } from "@/lib/pricing";
import { readPricedRates } from "@/lib/quote-blob";
import { draftTotals } from "@/lib/lead-draft";

const org = {
  default_rate: 76, trade_rates: JSON.stringify({ Plumbing: 90 }),
  markup_pct: 20, tax_pct: 0, tax_mode: "none", trip_fee: 40, min_labor_hours: 2,
};
const row = (v: Record<string, unknown>) => ({ customer_id: "c1", ...v });
const forRow = (v: Record<string, unknown>) => pricingInputs(orgForCustomer(org, readCustomerPricing(row(v))));

describe("customer rates fall back to the business rates", () => {
  it("nothing set = the org, untouched", () => {
    expect(readCustomerPricing(undefined)).toBeNull();
    expect(readCustomerPricing(row({ labor_rate: null, trip_fee: "", min_labor_hours: null, markup_pct: null }))).toBeNull();
    expect(orgForCustomer(org, null)).toBe(org);
  });

  it("each blank field keeps the business's value", () => {
    expect(forRow({ trip_fee: 10 })).toMatchObject({ rate: 76, tradeRates: { Plumbing: 90 }, tripFee: 10, minHrs: 2, markupPct: 20 });
    expect(forRow({ min_labor_hours: 1 })).toMatchObject({ rate: 76, tripFee: 40, minHrs: 1, markupPct: 20 });
    expect(forRow({ markup_pct: 5 })).toMatchObject({ rate: 76, tripFee: 40, minHrs: 2, markupPct: 5 });
  });

  it("a customer labor rate covers every trade", () => {
    const p = forRow({ labor_rate: "55.00" });
    expect(p).toMatchObject({ rate: 55, defaultRate: 55, tradeRates: null, tripFee: 40 });
    expect(rateForRoom("Plumbing", p)).toBe(55);
  });

  it("0 is a real choice for trip fee, minimum hours and markup, never for labor", () => {
    expect(forRow({ trip_fee: 0, min_labor_hours: 0, markup_pct: 0 })).toMatchObject({ tripFee: 0, minHrs: 0, markupPct: 0 });
    expect(forRow({ labor_rate: 0 }).rate).toBe(76);
    expect(readRateValue("tripFee", "-5")).toBeNull();
    expect(readRateValue("markupPct", "abc")).toBeNull();
  });

  it("per-quote overrides still win", () => {
    const o = orgForCustomer(org, readCustomerPricing(row({ labor_rate: 55, min_labor_hours: 1 })));
    expect(pricingInputs(o, { laborRate: 95, minLaborHours: 3 })).toMatchObject({ rate: 95, minHrs: 3 });
  });

  it("matches by customer id only", () => {
    const rows = [row({ labor_rate: 55 })];
    expect(customerPricingFrom(rows, "c1")?.laborRate).toBe(55);
    expect(customerPricingFrom(rows, "c2")).toBeNull();
    expect(customerPricingFrom(rows, undefined)).toBeNull();
  });
});

describe("a saved quote keeps the customer rates it was priced with", () => {
  it("minimum hours included, whatever the org or the customer say later", () => {
    const priced = readPricedRates({ pricedRates: { rate: 55, trades: null, tripFee: 0, markupPct: 0, taxPct: 0, minHrs: 1 } });
    expect(pricingInputs(org, { priced })).toMatchObject({ rate: 55, tripFee: 0, markupPct: 0, minHrs: 1 });
    expect(pricingInputs(org, { priced, minLaborHours: 4 }).minHrs).toBe(4);
  });

  it("a quote saved before minimum hours were kept uses the org's", () => {
    const priced = readPricedRates({ pricedRates: { rate: 76, trades: null } });
    expect(pricingInputs(org, { priced }).minHrs).toBe(2);
  });
});

describe("lead drafts", () => {
  const rooms = [{ name: "Plumbing", items: [{ id: "1", detail: "x", condition: "", comment: "", laborHrs: 1, materials: [{ n: "m", c: 100 }] }] }];

  it("price with the customer's rates", () => {
    // business: 2h minimum × $76 floor + $100 + 20% + $40 trip
    const business = draftTotals(rooms, org, "").total;
    const c = readCustomerPricing(row({ labor_rate: 55, trip_fee: 0, min_labor_hours: 0, markup_pct: 0 }));
    expect(draftTotals(rooms, orgForCustomer(org, c), "").total).toBe(155);
    expect(business).not.toBe(155);
  });

  it("the server read is scoped to the org and the customer, and never throws", async () => {
    const seen: [string, unknown][] = [];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => { seen.push([k, v]); return q; },
      maybeSingle: async () => ({ data: row({ labor_rate: 60 }), error: null }),
    };
    const sb = { from: () => q } as never;
    expect((await loadCustomerPricing(sb, "o1", "c1"))?.laborRate).toBe(60);
    expect(seen).toEqual([["org_id", "o1"], ["customer_id", "c1"]]);
    expect(await loadCustomerPricing(sb, "o1", null)).toBeNull();
    expect(await loadCustomerPricing({ from: () => { throw new Error("no table"); } } as never, "o1", "c1")).toBeNull();
  });
});
