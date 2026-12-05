/**
 * 2.0 sweep: a repeat website lead whose phone was typed "(316) 555-0101"
 * did not match the customer saved as "+13165550101" (exact .eq only), so
 * every repeat lead made a duplicate customer.
 */
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn(), resolveRecipients: jest.fn() }));
jest.mock("@/lib/lead-draft", () => ({ draftLeadQuote: jest.fn() }));
jest.mock("@/lib/sms-consent-server", () => ({ recordCustomerSmsConsent: jest.fn() }));
jest.mock("@/lib/referrals-server", () => ({ findReferrer: jest.fn(), recordReferralLead: jest.fn() }));

import { findLeadCustomer } from "@/lib/lead-intake";

type Row = { id: string; org_id: string; name?: string; phone?: string | null; email?: string | null };

function fakeDb(rows: Row[]) {
  return {
    from() {
      let out = [...rows];
      const q = {
        select: () => q,
        eq: (col: string, v: string) => { out = out.filter((r) => (r as Record<string, unknown>)[col] === v); return q; },
        ilike: (col: string, v: string) => { out = out.filter((r) => String((r as Record<string, unknown>)[col] || "").toLowerCase() === v.toLowerCase()); return q; },
        not: (col: string) => { out = out.filter((r) => (r as Record<string, unknown>)[col] != null); return q; },
        limit: async () => ({ data: out, error: null }),
      };
      return q;
    },
  } as never;
}

const ORG = "org1";
const rows: Row[] = [
  { id: "c1", org_id: ORG, name: "Pat", phone: "+13165550101", email: null },
  { id: "c2", org_id: ORG, name: "Sam", phone: null, email: "sam@x.com" },
  { id: "c9", org_id: "other", name: "Pat elsewhere", phone: "3165550199" },
];

describe("findLeadCustomer", () => {
  it("matches the same phone typed another way", async () => {
    expect(await findLeadCustomer(fakeDb(rows), ORG, "(316) 555-0101", null)).toBe("c1");
  });
  it("still matches an exact phone and an email in any case", async () => {
    expect(await findLeadCustomer(fakeDb(rows), ORG, "+13165550101", null)).toBe("c1");
    expect(await findLeadCustomer(fakeDb(rows), ORG, "", "SAM@x.com")).toBe("c2");
  });
  it("never matches another org's customer or a short number", async () => {
    expect(await findLeadCustomer(fakeDb(rows), ORG, "316-555-0199", null)).toBeNull();
    expect(await findLeadCustomer(fakeDb(rows), ORG, "0101", null)).toBeNull();
  });
});
