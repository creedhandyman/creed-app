import { alreadySent, samePhotos } from "@/lib/lead-resend";

const client = (answer: unknown) => {
  const q: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "gte", "order", "limit"]) q[m] = () => q;
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)).then(res, rej);
  return q as never;
};
const row = { client: "Pat", property: "12 Willow St", rooms: JSON.stringify({ leadDescription: "Faucet drips", booking: { date: "2026-12-28", start: "09:00" } }) };

test("finds the same request, not a different one", async () => {
  const db = client({ data: [row], error: null });
  expect(await alreadySent(db, "o", (l) => l.client === "Pat" && l.blob.booking?.start === "09:00")).toBe(true);
  expect(await alreadySent(db, "o", (l) => l.blob.leadDescription === "Fence gate")).toBe(false);
});

test("a look-up that fails never drops a request", async () => {
  expect(await alreadySent(client({ data: null, error: { message: "down" } }), "o", () => true)).toBe(false);
  expect(await alreadySent(client(new Error("down")), "o", () => true)).toBe(false);
  expect(await alreadySent(client({ data: [{ ...row, rooms: "not json" }], error: null }), "o", (l) => l.blob.leadDescription === "x")).toBe(false);
});

test("samePhotos treats missing and empty as the same", () => {
  expect(samePhotos(undefined, [])).toBe(true);
  expect(samePhotos(["a"], [])).toBe(false);
});
