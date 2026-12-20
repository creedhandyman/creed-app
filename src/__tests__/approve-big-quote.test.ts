/**
 * Review of ec5c778 (2026-12-20). The approve write only lands over the blob it
 * read, and it sent that WHOLE blob back as a URL filter. Supabase refuses a
 * request URL over ~25 KB (measured 2026-12-20: 25,125 chars ok, 25,250 → 400
 * "Bad Request"), so a big quote (about 60 prod jobs, 11 of them open quotes)
 * could not be signed online at all: the customer got an error. The mock here
 * refuses over-long URLs like the gateway does.
 */
jest.mock("@/lib/job-token", () => ({ verifyJobToken: () => true }));
jest.mock("@/lib/portal-session", () => ({ verifySession: () => null, PORTAL_COOKIE_NAME: "p" }));
jest.mock("@/lib/sms-consent-server", () => ({ recordCustomerSmsConsent: jest.fn() }));
jest.mock("@/lib/notify-server", () => ({ notifyQuoteApproved: jest.fn() }));

type Row = Record<string, unknown>;
const URL_LIMIT = 25_000;
const T: { job: Row; beforeUpdate?: () => void; updates: number } = { job: {}, updates: 0 };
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
          const url = new URLSearchParams(filters.map(([o, c, v]) => [c, `${o}.${v === null ? "null" : String(v)}`])).toString();
          if (url.length > URL_LIMIT) return Promise.resolve({ data: null, error: { message: "Bad Request" } }).then(res);
          if (!patch) return Promise.resolve({ data: [{ ...T.job }], error: null }).then(res);
          T.updates++;
          if (T.beforeUpdate) { const h = T.beforeUpdate; T.beforeUpdate = undefined; h(); }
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

const line = (i: number) => ({ id: String(i), detail: `Line ${i}: patch, prime & paint wall (2 coats), caulk trim`, comment: "Match \"agreeable gray\" in the hall; move furniture first.", condition: "P", laborHrs: 1, materials: [] });
const req = (name = "Pat Lee") => new NextRequest("https://x.test/api/jobs/approve", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jobId: "j1", token: "t", signatureType: "typed", signatureValue: name }),
}) as never;
const quote = (lines: number, sig: string | null) => ({
  id: "j1", status: "quoted", client_signature: sig, approved_at: null, archived: false, org_id: "o", customer_id: null, total: 900,
  rooms: JSON.stringify({ rooms: [{ name: "Whole house", items: Array.from({ length: lines }, (_, i) => line(i)) }] }), property: "12 Elm", client: "Pat",
});

beforeEach(() => { T.beforeUpdate = undefined; T.updates = 0; });

test("the test quote really is too big to send back as a filter", () => {
  const rooms = quote(90, "").rooms;
  expect(new URLSearchParams({ rooms: `eq.${rooms}` }).toString().length).toBeGreaterThan(URL_LIMIT);
});

test("a big quote saved with an empty signature can be approved online", async () => {
  T.job = quote(90, "");
  const r = await POST(req());
  expect(r.status).toBe(200);
  expect(T.job.client_signature).toBe("Pat Lee");
  expect(T.job.status).toBe("accepted");
  expect(JSON.parse(T.job.rooms as string).rooms[0].items).toHaveLength(90);
});

test("a big quote with a NULL signature can be approved online", async () => {
  T.job = quote(90, null);
  const r = await POST(req());
  expect(r.status).toBe(200);
  expect(T.job.client_signature).toBe("Pat Lee");
});

test("a big quote is still approved only once when two people sign at the same moment", async () => {
  T.job = quote(90, "");
  T.beforeUpdate = () => { T.job.client_signature = "Other Person"; T.job.status = "accepted"; };
  const r = await POST(req());
  expect(r.status).toBe(409);
  expect(T.job.client_signature).toBe("Other Person");
});

test("small quote, empty signature: an office save between read and write is kept (retry path)", async () => {
  T.job = quote(1, "");
  T.beforeUpdate = () => {
    const b = JSON.parse(T.job.rooms as string);
    b.jobNotes = "gate code 4411";
    T.job.rooms = JSON.stringify(b);
  };
  const r = await POST(req());
  expect(r.status).toBe(200);
  expect(T.updates).toBe(2);
  expect(JSON.parse(T.job.rooms as string).jobNotes).toBe("gate code 4411");
  expect(T.job.client_signature).toBe("Pat Lee");
});

test("a quote whose signature is only whitespace counts as signed (nothing written)", async () => {
  // Never written by the app; pinned so a change to the rule is deliberate.
  T.job = quote(1, " ");
  const r = await POST(req());
  expect(r.status).toBe(409);
  expect(T.updates).toBe(0);
});
