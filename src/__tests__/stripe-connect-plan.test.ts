import { connectPlan } from "@/lib/stripe-connect-plan";

test("no saved account → create", () => {
  expect(connectPlan("o1", null)).toEqual({ action: "create" });
});
test("a working account is never replaced", () => {
  expect(connectPlan("o1", { id: "acct_1", charges_enabled: true, metadata: { org_id: "o1" } })).toEqual({ action: "refuse" });
});
test("an unfinished account of ours is resumed, not replaced", () => {
  expect(connectPlan("o1", { id: "acct_1", charges_enabled: false, metadata: { org_id: "o1" } })).toEqual({ action: "resume", accountId: "acct_1" });
});
test("an account stamped for another org is not resumed", () => {
  expect(connectPlan("o1", { id: "acct_x", charges_enabled: false, metadata: { org_id: "o2" } })).toEqual({ action: "create" });
});
