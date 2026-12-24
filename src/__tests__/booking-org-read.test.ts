import { loadBookingOrg } from "@/lib/booking-server";

const client = (answer: unknown) => {
  const q: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "limit"]) q[m] = () => q;
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(answer).then(res);
  return q as never;
};

test("a read that failed is an error, not 'online booking isn't available'", async () => {
  await expect(loadBookingOrg(client({ data: null, error: { message: "fetch failed" } }), "demo")).rejects.toThrow("fetch failed");
});
test("unknown business, booking off, or no booking columns yet: not available", async () => {
  expect(await loadBookingOrg(client({ data: [], error: null }), "demo")).toBeNull();
  expect(await loadBookingOrg(client({ data: [{ id: "o", booking_enabled: false }], error: null }), "demo")).toBeNull();
  expect(await loadBookingOrg(client({ data: null, error: { code: "42703", message: "no column" } }), "demo")).toBeNull();
});
