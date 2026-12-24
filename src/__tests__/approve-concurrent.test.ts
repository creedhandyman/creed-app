/**
 * 2.0 roadmap: the approve route rewrote the whole job blob from the copy it
 * read. An office save landing between that read and the write was lost.
 * The write is now conditional on the blob it read; on a miss the approval
 * is applied again on the fresh copy.
 */
jest.mock("@/lib/job-token", () => ({ verifyJobToken: () => true }));
jest.mock("@/lib/portal-session", () => ({ verifySession: () => null, PORTAL_COOKIE_NAME: "p" }));
jest.mock("@/lib/sms-consent-server", () => ({ recordCustomerSmsConsent: jest.fn() }));
jest.mock("@/lib/notify-server", () => ({ notifyQuoteApproved: jest.fn() }));

type Row = Record<string, unknown>;
const T: { job: Row; beforeFirstUpdate?: () => void } = { job: {} };
jest.mock("@/lib/api-auth", () => ({
  serviceClient: () => ({
    from: () => {
      let patch: Row | null = null;
      const filters: [string, string, unknown][] = [];
      const q: Record<string, unknown> = {
        select: () => q,
        update: (p: Row) => { patch = p; return q; },
        eq: (c: string, v: unknown) => { filters.push(["eq", c, v]); return q; },
        is: (c: string, v: unknown) => { filters.push(["is", c, v]); return q; },
        limit: () => q,
        then: (res: (v: unknown) => unknown) => {
          if (!patch) return Promise.resolve({ data: [{ ...T.job }], error: null }).then(res);
          if (T.beforeFirstUpdate) { T.beforeFirstUpdate(); T.beforeFirstUpdate = undefined; }
          const ok = filters.every(([op, c, v]) => (op === "is" ? (T.job[c] ?? null) === v : T.job[c] === v));
          if (ok) Object.assign(T.job, patch);
          return Promise.resolve({ data: ok ? [{ id: T.job.id }] : [], error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));

import { POST } from "@/app/api/jobs/approve/route";
import { NextRequest } from "next/server";

const line = { id: "1", detail: "Fix door", comment: "", condition: "P", laborHrs: 1, materials: [] };
const req = () => new NextRequest("https://x.test/api/jobs/approve", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jobId: "j1", token: "t", signatureType: "typed", signatureValue: "Pat Lee" }),
}) as never;

test("an office save between read and write survives the approval", async () => {
  T.job = { id: "j1", status: "quoted", client_signature: null, archived: false, org_id: "o", customer_id: null, total: 76,
    rooms: JSON.stringify({ rooms: [{ name: "Carpentry", items: [line] }] }), property: "12 Elm", client: "Pat" };
  T.beforeFirstUpdate = () => {
    const b = JSON.parse(T.job.rooms as string);
    b.officeNote = "gate code 4411";
    T.job.rooms = JSON.stringify(b);
  };
  const r = await POST(req());
  expect(r.status).toBe(200);
  const saved = JSON.parse(T.job.rooms as string);
  expect(saved.officeNote).toBe("gate code 4411");
  expect(T.job.client_signature).toBe("Pat Lee");
  expect(T.job.status).toBe("accepted");
});

test("a quote saved with an EMPTY signature ('') can be approved (job b7c9cccc)", async () => {
  // The app stores "" for unsigned jobs; the write used to require NULL and
  // answered "This quote has already been approved." to every such customer.
  T.job = { id: "j1", status: "quoted", client_signature: "", approved_at: null, archived: false, org_id: "o", customer_id: "c1", total: 147.63,
    rooms: JSON.stringify({ rooms: [{ name: "Appliance", items: [line] }] }), property: "425 N Park Ridge", client: "Deborah" };
  const r = await POST(req());
  expect(r.status).toBe(200);
  expect(T.job.client_signature).toBe("Pat Lee");
  expect(T.job.status).toBe("accepted");
  expect(T.job.approved_at).toBeTruthy();
});

test("an empty-signature quote signed by someone else in between is refused once", async () => {
  T.job = { id: "j1", status: "quoted", client_signature: "", archived: false, org_id: "o", customer_id: null, total: 76,
    rooms: JSON.stringify({ rooms: [{ name: "Carpentry", items: [line] }] }), property: "12 Elm", client: "Pat" };
  T.beforeFirstUpdate = () => { T.job.client_signature = "Other Person"; T.job.status = "accepted"; };
  const r = await POST(req());
  expect(r.status).toBe(409);
  expect((await r.json()).already).toBe(true); // the page shows the signed quote
  expect(T.job.client_signature).toBe("Other Person");
});

test("a second approval is still refused", async () => {
  T.job = { id: "j1", status: "accepted", client_signature: "Someone", archived: false, org_id: "o", customer_id: null, total: 76,
    rooms: JSON.stringify({ rooms: [{ name: "Carpentry", items: [line] }] }), property: "12 Elm", client: "Pat" };
  const r = await POST(req());
  expect(r.status).toBe(409);
  expect((await r.json()).already).toBe(true);
});
