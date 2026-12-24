/** "Process all" (an owner's tap, force=1) pays the crew whether or not the
 *  weekly Auto Payroll switch is on. The schedule itself still needs it on. */
type Row = Record<string, unknown>;
const orgs: Row[] = [{ id: "o1", name: "Demo", auto_payroll_enabled: false }, { id: "o2", name: "Other", auto_payroll_enabled: false }];
const ran: string[] = [];

jest.mock("@/lib/payroll-runner", () => ({
  runPayrollForUser: async (o: { orgId: string; userName: string }) => { ran.push(`${o.orgId}:${o.userName}`); return { ok: true, entriesPaid: 1, totalHrs: 1, totalPay: 20 }; },
}));
jest.mock("@/lib/notify-server", () => ({ notifyPayrollAlert: async () => {} }));
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async (t: string) => (t === "owner" ? { data: { user: { id: "u1" } }, error: null } : { data: { user: null }, error: { message: "no" } }) },
    from: (table: string) => {
      const eq: Row = {};
      const rows = () => (table === "organizations" ? orgs.filter((r) => Object.entries(eq).every(([k, v]) => r[k] === v))
        : table === "profiles" ? [{ id: "u2", name: "Alex", rate: 20 }] : []);
      const q: Record<string, unknown> = {
        select: () => q, neq: () => q, insert: () => q, update: () => q, eq: (k: string, v: unknown) => { eq[k] = v; return q; },
        maybeSingle: async () => ({ data: { role: "owner", org_id: "o1", status: "active" } }),
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(res),
      };
      return q;
    },
  }),
}));

import { NextRequest } from "next/server";
import { GET } from "@/app/api/payroll/auto-run/route";
const call = (qs: string, token: string) => GET(new NextRequest(`http://x/api/payroll/auto-run${qs}`, { headers: { authorization: `Bearer ${token}` } }));

beforeEach(() => { ran.length = 0; process.env.CRON_SECRET = "cron"; });

test("an owner's Process all works with Auto Payroll off, for their own business only", async () => {
  await call("?force=1", "owner");
  expect(ran).toEqual(["o1:Alex"]);
});

test("the scheduled run still skips a business with Auto Payroll off", async () => {
  await call("", "cron");
  await call("?force=1", "cron");
  await call("", "owner");
  expect(ran).toEqual([]);
});
