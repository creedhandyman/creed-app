/**
 * 2.0 sweep: a repeat website lead whose phone was typed "(316) 555-0101"
 * did not match the customer saved as "+13165550101" (exact .eq only), so
 * every repeat lead made a duplicate customer.
 */
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn(), resolveRecipients: jest.fn() }));
jest.mock("@/lib/lead-draft", () => ({ draftLeadQuote: jest.fn() }));
jest.mock("@/lib/sms-consent-server", () => ({ recordCustomerSmsConsent: jest.fn() }));
jest.mock("@/lib/referrals-server", () => ({ findReferrer: jest.fn(), recordReferralLead: jest.fn() }));

import { findLeadCustomer, inputFromHeld } from "@/lib/lead-intake";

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
        order: () => q,
        limit: async () => ({ data: out, error: null }),
        range: async () => ({ data: out, error: null }),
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

describe("a restored held lead keeps when consent was given (2.0 sweep)", () => {
  it("consentAt is the submission time", () => {
    const l = inputFromHeld({ name: "Pat", phone: "3165550101", payload: { smsConsent: true, smsConsentText: "OK to text" }, created_at: "2026-12-01T15:00:00Z" });
    expect(l.consentAt).toBe("2026-12-01T15:00:00Z");
    expect(l.smsConsent).toBe(true);
  });
  it("the restore route reads created_at", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "app", "api", "leads", "review", "route.ts"), "utf8");
    expect(src).toContain("from_tag, email_tag, created_at\")");
  });
});
