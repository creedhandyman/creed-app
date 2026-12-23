/** Address lookups for the drive-time hints (lib/geo-locate). */
import { addrKey, locateAll } from "@/lib/geo-locate";
import { lookupAddress } from "@/lib/geo";

jest.mock("@/lib/geo", () => ({
  ...jest.requireActual("@/lib/geo"),
  hasGeocodeCache: () => false,
  lookupAddress: jest.fn(async () => "none"),
}));
const ask = lookupAddress as jest.Mock;

beforeEach(() => {
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
  ask.mockClear();
});
afterAll(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

it("an unknown address isn't asked again, until the business address says which city", async () => {
  const look = (org: string) => locateAll(["1 Main St"], org, () => true);
  expect((await look("")).points.get(addrKey("1 Main St"))).toBeNull();
  await look("");
  expect(ask).toHaveBeenCalledTimes(1);
  await look("9 Shop Rd, Wichita, KS");
  expect(ask).toHaveBeenCalledTimes(2);
  await look("9 Shop Rd, Wichita, KS");
  expect(ask).toHaveBeenCalledTimes(2);
});

it("no answer (service down) is not remembered as unknown", async () => {
  ask.mockResolvedValueOnce("failed");
  const r = await locateAll(["2 Main St"], "", () => true);
  expect(r.failed).toBe(true);
  expect(r.points.has(addrKey("2 Main St"))).toBe(false);
  await locateAll(["2 Main St"], "", () => true);
  expect(ask).toHaveBeenCalledTimes(2);
});
