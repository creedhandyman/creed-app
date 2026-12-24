/** The portal's "Request Work" form: the owner hears about it, and a resend
 *  after a lost answer doesn't make a second request. */
process.env.PORTAL_SESSION_SECRET = "test-secret";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fake";

type Row = Record<string, unknown>;
let jobs: Row[] = [];
const from = (table: string) => {
  const eqs: [string, unknown][] = [];
  let since = "";
  let insert: Row | null = null;
  const q: Record<string, unknown> = {};
  for (const m of ["select", "limit", "order"]) q[m] = () => q;
  q.eq = (k: string, v: unknown) => { eqs.push([k, v]); return q; };
  q.gte = (_k: string, v: string) => { since = v; return q; };
  q.insert = (r: Row) => { insert = { id: `j${jobs.length + 1}`, created_at: new Date().toISOString(), ...r }; return q; };
  const run = () => {
    if (table === "customers") return { data: [{ id: "c1", name: "Pat Demo", phone: "3165550199", email: null }], error: null };
    if (table === "addresses") return { data: [{ id: "a1", street: "12 Willow St", city: "Wichita", state: "KS", zip: "67203", label: null, customer_id: "c1", org_id: "o1" }], error: null };
    if (insert) { jobs.push(insert); return { data: insert, error: null }; }
    return { data: jobs.filter((j) => eqs.every(([k, v]) => j[k] === v) && String(j.created_at) >= since), error: null };
  };
  q.single = async () => run();
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res);
  return q;
};
jest.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from }) }));
jest.mock("@/lib/api-auth", () => ({ isSupabaseStorageUrl: () => true }));
const dispatch = jest.fn(async (_db: unknown, _p: Row) => ({ created: 1, texted: 0, pushed: 0, failures: 0 }));
const recipients = jest.fn(async () => [{ id: "owner" }]);
jest.mock("@/lib/notify-server", () => ({
  dispatchNotifications: (a: unknown, b: Row) => dispatch(a, b),
  resolveRecipients: () => recipients(),
}));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/portal/submit-work-order/route";
import { signSession, PORTAL_COOKIE_NAME } from "@/lib/portal-session";

const send = (body: Row) => POST(new NextRequest("http://app.test/api/portal/submit-work-order", {
  method: "POST",
  headers: { cookie: `${PORTAL_COOKIE_NAME}=${signSession({ customer_id: "c1", org_id: "o1", expires_at: Date.now() + 60_000 })}` },
  body: JSON.stringify(body),
}));
const ask = { addressId: "a1", description: "Faucet drips", photos: ["https://x/p.jpg"] };

beforeEach(() => { jobs = []; dispatch.mockClear(); recipients.mockImplementation(async () => [{ id: "owner" }]); });

test("the owner is alerted, like a website lead", async () => {
  expect((await send(ask)).status).toBe(200);
  expect(jobs).toHaveLength(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0][1]).toMatchObject({
    orgId: "o1", type: "new_lead", jobId: "j1", body: expect.stringContaining("Pat Demo · 12 Willow St"),
  });
});

test("an alert that fails never loses the request", async () => {
  recipients.mockImplementation(async () => { throw new Error("down"); });
  expect((await send(ask)).status).toBe(200);
  expect(jobs).toHaveLength(1);
});

test("the same request sent again (the answer was lost) is saved and alerted once", async () => {
  await send(ask);
  expect((await send(ask)).status).toBe(200);
  expect(jobs).toHaveLength(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
  // Different work, or the same work at another property, is a new request.
  await send({ ...ask, description: "Fence gate sags" });
  await send({ ...ask, addressId: "" });
  expect(jobs).toHaveLength(3);
});
