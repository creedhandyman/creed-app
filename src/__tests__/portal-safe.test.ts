import { portalJobFields, portalReceipt } from "@/lib/portal-safe";

test("portal receipts carry no cost, note, store, items or photo", () => {
  const r = portalReceipt({ id: "r1", job_id: "j1", receipt_date: "2026-11-02", amount: 182.4, note: "tile + thinset", vendor: "Lowe's", photo_url: "x", items: [] } as never);
  expect(r).toEqual({ id: "r1", job_id: "j1", receipt_date: "2026-11-02" });
});

test("portal jobs drop the internal fields /api/public/job strips", () => {
  const j = portalJobFields({ id: "j1", total: 500, platform_fee_cents: 150, stripe_payment_intent_id: "pi_1", created_by: "u1", referrer_tech_id: "t1", approved_ip: "1.2.3.4" });
  expect(j).toEqual({ id: "j1", total: 500 });
});
