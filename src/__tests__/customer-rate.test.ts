jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/lib/api-auth", () => ({ serviceClient: () => { throw new Error("no db in tests"); } }));
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn(), resolveRecipients: jest.fn(async () => []) }));
jest.mock("@/lib/anthropic-server", () => ({ callClaude: jest.fn() }));
import { customerRateFromHistory, normClient } from "@/lib/customer-rate";
import { draftTotals } from "@/lib/lead-draft";

const priced = (laborRate?: number) => JSON.stringify({ rooms: [{ name: "General", items: [] }], ...(laborRate ? { laborRate } : {}) });
let n = 0;
const job = (o: Record<string, unknown>) => ({ id: `j${++n}`, status: "quoted", created_at: `2026-11-${String(10 + n).padStart(2, "0")}`, ...o });

describe("customerRateFromHistory", () => {
  it("Keyrenter billed at $55 twice → $55, even with one default quote", () => {
    const jobs = [
      job({ client: "Keyrenter Wichita", rooms: priced(55) }),
      job({ client: "Keyrenter Wichita", rooms: priced(55) }),
      job({ client: "keyrenter wichita ", rooms: priced() }),
    ];
    expect(customerRateFromHistory(jobs, { client: "Keyrenter Wichita" }, 76)).toEqual({ rate: 55, uses: 2, of: 3 });
  });
  it("one hand-set rate is not a pattern", () => {
    const jobs = [job({ client: "Deborah", rooms: priced(55) }), job({ client: "Deborah", rooms: priced() })];
    expect(customerRateFromHistory(jobs, { client: "Deborah" }, 76)).toBeNull();
  });
  it("more default quotes than hand-set ones → null", () => {
    const jobs = [job({ client: "Acme", rooms: priced(55) }), job({ client: "Acme", rooms: priced(55) }),
      job({ client: "Acme", rooms: priced(76) }), job({ client: "Acme", rooms: priced() }), job({ client: "Acme", rooms: priced() })];
    expect(customerRateFromHistory(jobs, { client: "Acme" }, 76)).toBeNull();
  });
  it("matches by customer_id even when the name differs", () => {
    const jobs = [job({ customer_id: "c1", client: "GRID Property", rooms: priced(55) }), job({ customer_id: "c1", client: "Grid", rooms: priced(55) })];
    expect(customerRateFromHistory(jobs, { customerId: "c1", client: "someone" }, 76)?.rate).toBe(55);
  });
  it("skips leads, archived, unpriced and the job being edited", () => {
    const jobs = [
      job({ id: "self", client: "GRID", rooms: priced(55) }),
      job({ client: "GRID", status: "lead", rooms: priced(55) }),
      job({ client: "GRID", archived: true, rooms: priced(55) }),
      job({ client: "GRID", rooms: JSON.stringify({ laborRate: 55 }) }),
      job({ client: "GRID", rooms: priced(55) }),
    ];
    expect(customerRateFromHistory(jobs, { client: "GRID", excludeJobId: "self" }, 76)).toBeNull();
  });
  it("short names never match by name", () => {
    expect(normClient("G-R")).toBe("gr");
    const jobs = [job({ client: "GR", rooms: priced(55) }), job({ client: "GR", rooms: priced(55) })];
    expect(customerRateFromHistory(jobs, { client: "GR" }, 76)).toBeNull();
  });
});

describe("draftTotals with a customer rate", () => {
  const org = { default_rate: 76, min_labor_hours: 2, trade_rates: null, tax_pct: 0, trip_fee: 0, markup_pct: 0 };
  const rooms = [{ name: "General", items: [{ detail: "Fix door", laborHrs: 1, materials: [] }] }] as never;
  it("minimum charge follows the override: 2h × $55 = $110", () => {
    expect(draftTotals(rooms, org as never, "").total).toBe(152);
    expect(draftTotals(rooms, org as never, "", 55).total).toBe(110);
  });
});
