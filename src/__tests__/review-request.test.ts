/** The review request: the card link in the message, and one ask per person. */
import { googleReviewLink, reviewCardUrl, reviewMessage, reviewSmsBody } from "../lib/review-link";
import { lastAskedAt, reviewKeys } from "../lib/review-cooldown";
import { alreadyAskedReason } from "../lib/review-cooldown-server";
import { withOptOut } from "../lib/sms-consent";

const link = reviewCardUrl("https://app.test", "org-1", "job-1");
const vars = { customer_name: "Sam", business_name: "Acme", job_property: "1 Main St", review_link: link };

describe("the message", () => {
  it("links the review card", () => {
    expect(link).toBe("https://app.test/review?org=org-1&job=job-1");
    expect(reviewMessage(null, vars)).toContain(link);
    expect(reviewMessage(null, vars)).not.toMatch(/star rating/i);
  });

  it("adds the link to an owner's template that leaves it out", () => {
    expect(reviewMessage("Thanks {customer_name}!", vars)).toBe(`Thanks Sam!\n${link}`);
  });

  it("keeps the link last in a text, and the STOP line appears once", () => {
    const sms = reviewSmsBody(reviewMessage(null, vars), link);
    expect(sms.endsWith(link)).toBe(true);
    expect(withOptOut(sms)).toBe(sms);
    expect(sms.match(/STOP/g)).toHaveLength(1);
  });

  it("reads a Google link pasted without https, and ignores junk", () => {
    expect(googleReviewLink("g.page/r/abc/review")).toBe("https://g.page/r/abc/review");
    expect(googleReviewLink(" https://g.page/r/abc ")).toBe("https://g.page/r/abc");
    expect(googleReviewLink("javascript:alert(1)")).toBe("");
    expect(googleReviewLink("ask me")).toBe("");
    expect(googleReviewLink(null)).toBe("");
  });
});

describe("one ask per person", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const sam = { phone: "(316) 555-0100", email: "Sam@x.com" };
  const by = (id: string) => (id === "c1" ? sam : id === "c2" ? { phone: "316-555-0100" } : null);
  const asked = (over: object) => ({ rooms: null, customer_id: "c1", review_requested_at: "2026-11-01T00:00:00Z", ...over });

  it("skips a repeat customer for six months", () => {
    const keys = reviewKeys(null, "c1", sam);
    expect(lastAskedAt(keys, [asked({})], by, now)).toBe("2026-11-01T00:00:00Z");
    expect(lastAskedAt(keys, [asked({ review_requested_at: "2026-05-01T00:00:00Z" })], by, now)).toBeNull();
  });

  it("knows the same phone on a second customer record", () => {
    expect(lastAskedAt(reviewKeys(null, "c2", by("c2")), [asked({})], by, now)).not.toBeNull();
  });

  it("asks a property manager's next tenant, and not the same tenant twice", () => {
    const tenant = (phone: string) => JSON.stringify({ residentName: "T", residentPhone: phone });
    const past = [asked({ rooms: tenant("316-555-0111") })];
    expect(lastAskedAt(reviewKeys(tenant("316-555-0222"), "c1", sam), past, by, now)).toBeNull();
    expect(lastAskedAt(reviewKeys(tenant("(316) 555-0111"), "c1", sam), past, by, now)).not.toBeNull();
  });

  function fakeDb(jobs: object[], error: { message: string } | null = null) {
    const chain = (result: object) => {
      const c: Record<string, unknown> = { then: (ok: (v: object) => unknown) => ok(result) };
      for (const m of ["select", "eq", "gte", "in"]) c[m] = () => c;
      return c;
    };
    return { from: (t: string) => chain(t === "jobs" ? { data: jobs, error } : { data: [{ id: "c1", ...sam }], error: null }) } as never;
  }

  it("tells the cron why it skipped", async () => {
    await expect(alreadyAskedReason(fakeDb([asked({})]), "org-1", null, sam, "c1", now)).resolves.toMatch(/already asked on Oct 31, 2026/);
    await expect(alreadyAskedReason(fakeDb([]), "org-1", null, sam, "c1", now)).resolves.toBeNull();
  });

  it("does not send blind when the history can't be read", async () => {
    await expect(alreadyAskedReason(fakeDb([], { message: "down" }), "org-1", null, sam, "c1", now)).rejects.toThrow("down");
  });
});
