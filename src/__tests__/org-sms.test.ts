import { smsSenderFor, orgSenderReady, checkApplication, checkAdminUpdate, orgForNumber, canApply } from "@/lib/org-sms";
import { scopeToOrg, pickMatch, type MatchInput } from "@/lib/sms-inbound";
import { sendSms } from "@/lib/sms";
import fs from "fs";
import path from "path";

const SUB = "AC" + "a".repeat(32);
const SVC = "MG" + "b".repeat(32);
const approved = { status: "approved", subaccount_sid: SUB, messaging_service_sid: SVC, phone_number: "+13165550100" };
const sharedEnv = { TWILIO_ACCOUNT_SID: "AC" + "c".repeat(32), TWILIO_MESSAGING_SERVICE_SID: "MG" + "d".repeat(32) };

describe("per-business texting number: who a text goes from", () => {
  it("flag off: always Creed's shared sender, even for an approved business", () => {
    expect(smsSenderFor(approved, sharedEnv)).toEqual({ accountSid: sharedEnv.TWILIO_ACCOUNT_SID, messagingServiceSid: sharedEnv.TWILIO_MESSAGING_SERVICE_SID, own: false });
  });
  it("flag on + approved: the business's own subaccount and Messaging Service", () => {
    expect(smsSenderFor(approved, { ...sharedEnv, ORG_SMS_NUMBERS: "1" })).toEqual({ accountSid: SUB, messagingServiceSid: SVC, own: true });
  });
  it("anything short of approved with valid ids falls back to shared", () => {
    expect(orgSenderReady({ ...approved, status: "in_review" }, true)).toBe(false);
    expect(orgSenderReady({ ...approved, subaccount_sid: "AC123" }, true)).toBe(false);
    expect(orgSenderReady({ ...approved, messaging_service_sid: null }, true)).toBe(false);
    expect(orgSenderReady(null, true)).toBe(false);
  });
  it("sendSms posts to the business's subaccount with its Messaging Service", async () => {
    const env = process.env;
    process.env = { ...env, TWILIO_ACCOUNT_SID: sharedEnv.TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN: "tok", TWILIO_MESSAGING_SERVICE_SID: sharedEnv.TWILIO_MESSAGING_SERVICE_SID };
    const calls: { url: string; body: string }[] = [];
    const realFetch = global.fetch;
    global.fetch = (async (url: string, init: { body: string }) => {
      calls.push({ url, body: init.body });
      return { ok: true, json: async () => ({ sid: "SM1" }) };
    }) as unknown as typeof fetch;
    try {
      await sendSms("3165550101", "hi", { sender: { accountSid: SUB, messagingServiceSid: SVC, own: true } });
      await sendSms("3165550101", "hi");
    } finally {
      global.fetch = realFetch;
      process.env = env;
    }
    expect(calls[0].url).toContain(`/Accounts/${SUB}/Messages.json`);
    expect(new URLSearchParams(calls[0].body).get("MessagingServiceSid")).toBe(SVC);
    expect(calls[1].url).toContain(`/Accounts/${sharedEnv.TWILIO_ACCOUNT_SID}/Messages.json`);
    expect(new URLSearchParams(calls[1].body).get("MessagingServiceSid")).toBe(sharedEnv.TWILIO_MESSAGING_SERVICE_SID);
  });
});

describe("sign-up form", () => {
  const good = {
    brandType: "standard", legalName: "Creed Handyman LLC", ein: "12-3456789", street: "1 Main", city: "Wichita", state: "ks",
    zip: "67202", contactName: "Bernard Reed", contactEmail: "b@example.com", contactPhone: "+1 (316) 555-0101",
    optInHow: "Customers tick a box on the quote request form.", agreed: true,
  };
  it("accepts a complete EIN sign-up and cleans it", () => {
    const { app, missing } = checkApplication(good);
    expect(missing).toEqual([]);
    expect(app.ein).toBe("123456789");
    expect(app.state).toBe("KS");
    expect(app.contactPhone).toBe("3165550101");
  });
  it("a sole proprietor needs no EIN; a standard brand does", () => {
    expect(checkApplication({ ...good, ein: "" }).missing).toEqual(["ein"]);
    const sp = checkApplication({ ...good, brandType: "sole_prop", ein: "" });
    expect(sp.missing).toEqual([]);
    expect(sp.app.ein).toBeUndefined();
  });
  it("lists what's missing", () => {
    expect(checkApplication({ ...good, contactEmail: "nope", agreed: false, zip: "67" }).missing).toEqual(["zip", "contactEmail", "agreed"]);
  });
  it("can't resubmit while in review or approved", () => {
    expect(canApply("none")).toBe(true);
    expect(canApply("needs_fix")).toBe(true);
    expect(canApply("in_review")).toBe(false);
    expect(canApply("approved")).toBe(false);
  });
});

describe("admin approval record", () => {
  it("approved needs all three ids", () => {
    expect(checkAdminUpdate({ status: "approved", subaccount_sid: SUB }).ok).toBe(false);
    const r = checkAdminUpdate({ status: "approved", subaccount_sid: SUB, messaging_service_sid: SVC, phone_number: "(316) 555-0100" });
    expect(r.ok && r.patch.phone_number).toBe("+13165550100");
  });
  it("rejects malformed ids", () => {
    expect(checkAdminUpdate({ status: "in_review", subaccount_sid: "MG" + "a".repeat(32) }).ok).toBe(false);
    expect(checkAdminUpdate({ status: "in_review", phone_number: "555" }).ok).toBe(false);
  });
});

describe("incoming texts to a business's own number", () => {
  const orgs = [{ org_id: "o1", phone_number: "+13165550100" }, { org_id: "o2", phone_number: "+13165550200" }];
  it("finds the business by the number texted", () => {
    expect(orgForNumber("+1 316 555 0200", orgs)?.org_id).toBe("o2");
    expect(orgForNumber("+13163685929", orgs)).toBeNull();
  });
  it("only that business's customers can own the text", () => {
    const input: MatchInput = {
      thread: { orgId: "o1", jobId: "j1", customerId: "c1" },
      customers: [{ id: "c1", orgId: "o1", name: "A" }, { id: "c2", orgId: "o2", name: "B" }],
      customerJobs: [{ id: "j2", customerId: "c2", orgId: "o2", status: "quoted", createdAt: "2026-12-01" }],
      residentJobs: [],
      textingOrgs: [],
    };
    // Shared number: the thread with o1 wins.
    expect(pickMatch(input).orgId).toBe("o1");
    // Sent to o2's own number: o2's customer, not o1's thread.
    const m = pickMatch(scopeToOrg(input, "o2"));
    expect(m).toMatchObject({ orgId: "o2", customerId: "c2", jobId: "j2", status: "customer" });
    // A stranger texting o2's number lands with o2 instead of being held.
    expect(pickMatch(scopeToOrg({ ...input, thread: null, customers: [], customerJobs: [] }, "o2")).orgId).toBe("o2");
  });
});

describe("wiring", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", "..", p), "utf8");
  it("automatic customer texts ask for the business's sender", () => {
    expect(read("src/lib/sms-log.ts")).toContain("sender: await orgSmsSender(supabase, m.orgId)");
    expect(read("src/app/api/quotes/followup/route.ts")).toContain("orgSmsSender(supabase, j.org_id)");
    expect(read("src/app/api/reviews/dispatch/route.ts")).toContain("orgSmsSender(supabase, row.org_id)");
    expect(read("src/app/api/portal/request-link/route.ts")).toContain("orgSmsSender(supabase, c.org_id)");
  });
  it("incoming texts and delivery reports accept a business subaccount's signature", () => {
    expect(read("src/app/api/sms/inbound/route.ts")).toContain("matchInbound(supabase, from, numberOrg?.org_id)");
    expect(read("src/app/api/sms/status/route.ts")).toContain("validTwilioRequest(");
  });
  it("the migration gives the app read-only access (only the server writes)", () => {
    const sql = read("supabase/migrations/20261206_org_texting_numbers.sql");
    expect(sql).toMatch(/FOR SELECT TO authenticated/);
    expect(sql).not.toMatch(/FOR (INSERT|UPDATE|DELETE|ALL)/);
  });
  it("the sign-up route never calls Twilio", () => {
    expect(read("src/app/api/texting/route.ts")).not.toMatch(/twilio\.com|sendSms/);
    expect(read("src/app/api/texting/admin/route.ts")).not.toMatch(/twilio\.com|sendSms/);
  });
});
