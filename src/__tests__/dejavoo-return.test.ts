import { NextRequest } from "next/server";

jest.mock("@/lib/api-auth", () => ({ serviceClient: () => ({}) }));
jest.mock("@/lib/site-url", () => ({ siteOrigin: () => "https://app.test" }));
jest.mock("@/lib/dejavoo-payments", () => ({
  loadAttempt: jest.fn(async (_db: unknown, ref: string) => (ref === "CRabc" ? { job_id: "job-1" } : null)),
}));

import { GET } from "@/app/api/dejavoo/return/route";

const where = async (query: string) =>
  (await GET(new NextRequest(`https://app.test/api/dejavoo/return?${query}`))).headers.get("location");

test("iPOSpays' appended '?…' doesn't lose the payment reference", async () => {
  const paid = "https://app.test/payment/success?job_id=job-1&dv_ref=CRabc";
  expect(await where("ref=CRabc?responseCode=200&responseMessage=Success")).toBe(paid);
  expect(await where("ref=CRabc&src=dv?responseCode=200&responseMessage=Success")).toBe(paid);
});

test("an unknown reference never claims the card wasn't charged", async () => {
  expect(await where("ref=CRnope")).toBe("https://app.test/payment/success");
});
