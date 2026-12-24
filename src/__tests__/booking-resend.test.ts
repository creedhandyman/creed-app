/** A booking saved, the answer got lost, and the customer tapped again: they
 *  were told somebody took the time they were already holding. */
type Row = Record<string, unknown>;
let leads: Row[] = [];
const q: Record<string, unknown> = {};
for (const m of ["from", "select", "eq", "gte", "order", "limit"]) q[m] = () => q;
q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: leads, error: null }).then(res);
jest.mock("@/lib/api-auth", () => ({ serviceClient: () => q }));
jest.mock("@/lib/notify-server", () => ({}));
jest.mock("@/lib/sms-consent-server", () => ({}));
jest.mock("@/lib/lead-draft", () => ({}));
jest.mock("@/lib/email", () => ({}));
jest.mock("@/lib/booking-server", () => ({
  loadBookingOrg: async () => ({ id: "o", name: "Demo Handyman", settings: { tz: "America/Chicago", daysAhead: 14 } }),
  loadBusyVisits: async () => [],
}));
jest.mock("@/lib/booking", () => ({ ...jest.requireActual("@/lib/booking"), isSlotOpen: () => false }));
jest.mock("@/lib/rate-limit", () => ({
  clientIp: () => "", addressTag: () => "", memoryLimit: () => true, publicFormLimit: async () => ({ ok: true }), formLimitMessage: () => "",
}));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/public/booking/route";

const book = (name: string) => POST(new NextRequest("http://app.test/api/public/booking", {
  method: "POST",
  body: JSON.stringify({ slug: "demo", date: "2026-12-28", time: "09:00", name, phone: "3165550199", street: "12 Willow St", city: "Wichita", description: "Faucet drips" }),
}));

test("their own booking comes back as booked; someone else's is still taken", async () => {
  leads = [{ client: "Pat Demo", property: "12 Willow St, Wichita", rooms: JSON.stringify({ booking: { date: "2026-12-28", start: "09:00" } }) }];
  const mine = await book("Pat Demo");
  expect(mine.status).toBe(200);
  expect(await mine.json()).toMatchObject({ ok: true, date: "2026-12-28", time: "09:00" });
  const other = await book("Sam Other");
  expect(other.status).toBe(409);
  expect((await other.json()).taken).toBe(true);
});
