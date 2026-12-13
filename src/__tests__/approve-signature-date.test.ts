/**
 * The signed date on a quote is the BUSINESS's calendar day (burn sweep
 * 2026-12-12). The approve routes run on Vercel, whose clock is UTC, and
 * stamped `signature_date` with the server's own date: a customer who signed
 * at 8:30 pm in Wichita on Dec 11 got "12/12/2026" (the customer portal
 * lists the signed quote under that date).
 *
 * The route test uses a business at UTC+14 so it fails on ANY server clock
 * (UTC like Vercel, or Central like the dev machine) when the route ignores
 * the business's zone.
 */
jest.mock("@/lib/job-token", () => ({ verifyJobToken: () => true }));
jest.mock("@/lib/portal-session", () => ({ verifySession: () => null, PORTAL_COOKIE_NAME: "p" }));
jest.mock("@/lib/sms-consent-server", () => ({ recordCustomerSmsConsent: jest.fn() }));
jest.mock("@/lib/notify-server", () => ({ notifyQuoteApproved: jest.fn() }));

type Row = Record<string, unknown>;
const T: { job: Row; org: Row } = { job: {}, org: {} };
jest.mock("@/lib/api-auth", () => ({
  serviceClient: () => ({
    from: (table: string) => {
      let patch: Row | null = null;
      const q: Record<string, unknown> = {
        select: () => q,
        update: (p: Row) => { patch = p; return q; },
        eq: () => q,
        is: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: table === "organizations" ? T.org : T.job, error: null }),
        then: (res: (v: unknown) => unknown) => {
          if (patch) Object.assign(T.job, patch);
          return Promise.resolve({ data: patch ? [{ id: T.job.id }] : [{ ...T.job }], error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));

import { POST } from "@/app/api/jobs/approve/route";
import { signatureDate } from "@/lib/approve-job";
import { NextRequest } from "next/server";

const line = { id: "1", detail: "Fix door", comment: "", condition: "P", laborHrs: 1, materials: [] };
const req = () => new NextRequest("https://x.test/api/jobs/approve", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jobId: "j1", token: "t", signatureType: "typed", signatureValue: "Pat Lee" }),
}) as never;

afterEach(() => jest.useRealTimers());

test("signatureDate reads the day in the business's zone", () => {
  expect(signatureDate("2026-12-12T02:30:00.000Z", "America/Chicago")).toBe("12/11/2026");
  expect(signatureDate("2026-12-12T18:00:00.000Z", "America/Chicago")).toBe("12/12/2026");
  // A bad zone falls back to the machine's clock instead of throwing.
  expect(signatureDate("2026-12-12T02:30:00.000Z", "Not/AZone")).toBe(new Date("2026-12-12T02:30:00.000Z").toLocaleDateString());
});

test("the approve route dates the signature in the business's zone, not the server's", async () => {
  // Dec 11, 12:00 UTC = Dec 11 on a UTC or Central server, Dec 12 at UTC+14.
  jest.useFakeTimers({ now: new Date("2026-12-11T12:00:00.000Z"), doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "setTimeout", "setInterval"] });
  T.org = { booking_tz: "Pacific/Kiritimati" };
  T.job = { id: "j1", status: "quoted", client_signature: "", archived: false, org_id: "o", customer_id: null, total: 76,
    rooms: JSON.stringify({ rooms: [{ name: "Carpentry", items: [line] }] }), property: "12 Elm", client: "Pat" };
  const r = await POST(req());
  expect(r.status).toBe(200);
  expect(T.job.signature_date).toBe("12/12/2026");
});
