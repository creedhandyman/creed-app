import { quickQuestionOffer, quickQuestionText } from "@/lib/quote-followup";

const n = { type: "quote_viewed", job_id: "j1" };
const job = { id: "j1", status: "quoted", quote_sent_at: "2026-12-05T10:00:00Z" };

describe("one-tap 'any questions?' text (2.0 roadmap)", () => {
  it("offered on a quote-opened or follow-up alert for an unsigned quote with a phone", () => {
    expect(quickQuestionOffer(n, job, "(316) 555-0101")).toBe(true);
    expect(quickQuestionOffer({ ...n, type: "quote_followup" }, job, "3165550101")).toBe(true);
  });
  it("not offered once signed, past quoted, archived, without a phone, or on other alerts", () => {
    expect(quickQuestionOffer(n, { ...job, rooms: JSON.stringify({ approval: { at: "x" } }) }, "3165550101")).toBe(false);
    expect(quickQuestionOffer(n, { ...job, status: "accepted" }, "3165550101")).toBe(false);
    expect(quickQuestionOffer(n, { ...job, archived: true }, "3165550101")).toBe(false);
    expect(quickQuestionOffer(n, job, "")).toBe(false);
    expect(quickQuestionOffer(n, job, "555-01")).toBe(false);
    expect(quickQuestionOffer({ ...n, type: "new_lead" }, job, "3165550101")).toBe(false);
    expect(quickQuestionOffer(n, undefined, "3165550101")).toBe(false);
  });
  it("one line in the owner's voice with the link", () => {
    expect(quickQuestionText({ customer: "Sam Lee", owner: "Bernard Reed", business: "Creed Handyman", property: "12 Elm St", link: "https://x/s" }))
      .toBe("Hi Sam, it's Bernard with Creed Handyman. Any questions on the quote for 12 Elm St? Happy to adjust anything. https://x/s");
    expect(quickQuestionText({ customer: "", owner: "", business: "", property: "", link: "L" }))
      .toBe("Hi there, it's us. Any questions on the quote? Happy to adjust anything. L");
  });
  it("opens the owner's own Messages app, never Twilio", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "components", "NotificationsPanel.tsx"), "utf8");
    expect(src).toContain("window.location.href = smsHref(");
    expect(src).not.toMatch(/sendSms|\/api\/sms/);
  });
});
