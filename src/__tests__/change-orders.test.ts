import {
  addChangeOrder, canChangeOrder, cleanCoInput, coAmountText, coApprovalText, coSum, decideChangeOrder,
  customerChangeOrders, editChangeOrder, pendingChangeOrders, readChangeOrders, sendChangeOrder, type ChangeOrder,
} from "@/lib/change-orders";
import { tierRowTotals } from "@/lib/quote-totals";
import { applyApproval } from "@/lib/approve-job";

const NOW = "2026-12-02T18:00:00.000Z";
const co = (over: Partial<ChangeOrder> = {}): ChangeOrder => ({ id: "c1", n: 1, title: "Replace rotted fascia", amount: 240, hours: 2, materials: 60, status: "sent", created_at: NOW, ...over });
const job = (list: ChangeOrder[], over: Record<string, unknown> = {}) => ({
  status: "active", total: 1000, total_labor: 700, total_mat: 300, total_hrs: 10, amount_paid: 0,
  rooms: JSON.stringify({ workOrder: [{ room: "Exterior", detail: "Paint trim", done: true }], approval: { v: 1 }, changeOrders: list }),
  ...over,
});

describe("reading", () => {
  test("bad data never throws and drops broken rows", () => {
    expect(readChangeOrders("{not json")).toEqual([]);
    expect(readChangeOrders(JSON.stringify({ changeOrders: [null, { id: "x" }, { id: "a", title: "Ok", status: "nope" }, co()] }))).toHaveLength(1);
  });
  test("only approved ones count toward the job", () => {
    const rooms = JSON.stringify({ changeOrders: [co({ status: "approved" }), co({ id: "c2", n: 2, status: "sent", amount: 500 }), co({ id: "c3", n: 3, status: "approved", amount: -50, hours: 0, materials: 0 })] });
    expect(coSum(rooms)).toEqual({ amount: 190, labor: 130, mat: 60, hrs: 2, count: 2 });
    expect(pendingChangeOrders(rooms).map((c) => c.id)).toEqual(["c2"]);
  });
  test("which jobs can take one", () => {
    expect(["accepted", "scheduled", "active", "complete", "invoiced"].every(canChangeOrder)).toBe(true);
    expect(["lead", "quoted", "paid", "", undefined].some(canChangeOrder)).toBe(false);
  });
});

describe("drafting", () => {
  test("input is checked", () => {
    expect(cleanCoInput({ title: "  ", amount: 10 }).ok).toBe(false);
    expect(cleanCoInput({ title: "x", amount: 100, materials: 150 }).ok).toBe(false);
    expect(cleanCoInput({ title: "x", amount: 9e9 }).ok).toBe(false);
    expect(cleanCoInput({ title: " Extra outlet ", amount: "120.456", hours: "1.5" })).toEqual({ ok: true, value: { title: "Extra outlet", note: "", amount: 120.46, hours: 1.5, materials: 0 } });
  });
  test("a new one is a numbered draft; the same id is never added twice", () => {
    const rooms = { changeOrders: [co({ n: 4 })] };
    const list = addChangeOrder(rooms, { title: "More", amount: 0 }, { id: "c9", nowIso: NOW, by: "Alex" });
    expect(list[1]).toMatchObject({ id: "c9", n: 5, status: "draft", amount: 0, created_by: "Alex" });
    expect(addChangeOrder({ changeOrders: list }, { title: "More", amount: 0 }, { id: "c9", nowIso: NOW })).toHaveLength(2);
  });
  test("a draft with no price can't be sent; a priced one can", () => {
    expect(sendChangeOrder({ changeOrders: [co({ status: "draft", amount: 0 })] }, "c1", NOW)).toBeNull();
    expect(sendChangeOrder({ changeOrders: [co({ status: "draft" })] }, "c1", NOW)![0]).toMatchObject({ status: "sent", sent_at: NOW });
  });
  test("editing a sent one takes it back to draft; a decided one can't be edited", () => {
    const next = editChangeOrder({ changeOrders: [co({ sent_at: NOW })] }, "c1", { title: "New words", amount: 300 })!;
    expect(next[0]).toMatchObject({ title: "New words", amount: 300, status: "draft" });
    expect(next[0].sent_at).toBeUndefined();
    expect(next[0].materials).toBeUndefined();
    expect(editChangeOrder({ changeOrders: [co({ status: "approved" })] }, "c1", { title: "x", amount: 1 })).toBeNull();
  });
});

describe("deciding", () => {
  test("customer approval adds the price, hours and materials, and a crew task", () => {
    const r = decideChangeOrder(job([co()]), "c1", "approve", { who: "customer", nowIso: NOW, signer: "Ben Turner" });
    if (!r.ok) throw new Error(r.error);
    expect(r.patch).toEqual({ total: 1240, total_labor: 880, total_mat: 360, total_hrs: 12 });
    expect(r.co).toMatchObject({ status: "approved", decided_at: NOW, approval: { via: "online", signer: "Ben Turner" } });
    const wo = r.blob.workOrder as Record<string, unknown>[];
    expect(wo).toHaveLength(2);
    expect(wo[1]).toMatchObject({ room: "Change order #1", detail: "Replace rotted fascia", done: false, custom: true, coId: "c1" });
    expect(r.blob.approval).toEqual({ v: 1 }); // the rest of the blob is kept
    expect(coSum(r.blob).amount).toBe(240);
  });
  test("a customer can only answer one that was sent", () => {
    expect(decideChangeOrder(job([co({ status: "draft" })]), "c1", "approve", { who: "customer", nowIso: NOW })).toMatchObject({ ok: false, code: "state" });
    expect(decideChangeOrder(job([co({ status: "approved" })]), "c1", "approve", { who: "customer", nowIso: NOW })).toMatchObject({ ok: false, code: "state" });
    expect(decideChangeOrder(job([co()]), "nope", "approve", { who: "customer", nowIso: NOW })).toMatchObject({ ok: false, code: "not_found" });
    expect(decideChangeOrder(job([co()]), "c1", "void", { who: "customer", nowIso: NOW })).toMatchObject({ ok: false });
  });
  test("the office can record a yes on a priced draft, with how and who", () => {
    const r = decideChangeOrder(job([co({ status: "draft" })]), "c1", "approve", { who: "office", nowIso: NOW, via: "phone", signer: "Ben Turner", by: "Sam" });
    if (!r.ok) throw new Error(r.error);
    expect(r.co.approval).toEqual({ via: "phone", signer: "Ben Turner", by: "Sam" });
    expect(coApprovalText(r.co)).toBe("Approved by phone, by Ben Turner, recorded by Sam");
  });
  test("no price, a closed job, or a paid-past total refuses", () => {
    expect(decideChangeOrder(job([co({ amount: 0 })]), "c1", "approve", { who: "office", nowIso: NOW })).toMatchObject({ ok: false, code: "no_price" });
    expect(decideChangeOrder(job([co()], { status: "paid" }), "c1", "approve", { who: "customer", nowIso: NOW })).toMatchObject({ ok: false, code: "closed" });
    expect(decideChangeOrder(job([co({ amount: -400, materials: 0 })], { amount_paid: 800 }), "c1", "approve", { who: "customer", nowIso: NOW })).toMatchObject({ ok: false, code: "below_paid" });
  });
  test("a credit lowers the price and adds no crew task", () => {
    const r = decideChangeOrder(job([co({ amount: -100, hours: 0, materials: 0 })]), "c1", "approve", { who: "customer", nowIso: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(r.patch.total).toBe(900);
    expect((r.blob.workOrder as unknown[]).length).toBe(1);
  });
  test("declining changes no money", () => {
    const r = decideChangeOrder(job([co()]), "c1", "decline", { who: "customer", nowIso: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(r.patch).toEqual({});
    expect(r.co.status).toBe("declined");
  });
  test("cancelling an approved one takes the price back off and removes the unticked task", () => {
    const a = decideChangeOrder(job([co()]), "c1", "approve", { who: "customer", nowIso: NOW });
    if (!a.ok) throw new Error(a.error);
    const after = { status: "active", ...a.patch, amount_paid: 0, rooms: JSON.stringify(a.blob) };
    const v = decideChangeOrder(after, "c1", "void", { who: "office", nowIso: NOW });
    if (!v.ok) throw new Error(v.error);
    expect(v.patch).toEqual({ total: 1000, total_labor: 700, total_mat: 300, total_hrs: 10 });
    expect((v.blob.workOrder as unknown[]).length).toBe(1);
    expect(v.co.approval).toBeUndefined();
    expect(coSum(v.blob).count).toBe(0);
  });
  test("a task the crew already ticked stays when its change order is cancelled", () => {
    const a = decideChangeOrder(job([co()]), "c1", "approve", { who: "customer", nowIso: NOW });
    if (!a.ok) throw new Error(a.error);
    const wo = (a.blob.workOrder as Record<string, unknown>[]).map((w) => ({ ...w, done: true }));
    const v = decideChangeOrder({ status: "active", ...a.patch, rooms: JSON.stringify({ ...a.blob, workOrder: wo }) }, "c1", "void", { who: "office", nowIso: NOW });
    if (!v.ok) throw new Error(v.error);
    expect((v.blob.workOrder as unknown[]).length).toBe(2);
  });
  test("a paid job's approved change order is locked", () => {
    expect(decideChangeOrder(job([co({ status: "approved" })], { status: "paid" }), "c1", "void", { who: "office", nowIso: NOW })).toMatchObject({ ok: false, code: "closed" });
  });
});

describe("the row rule: quote totals + approved change orders", () => {
  const blob = { tieredQuote: true, tierTotals: { base: 500, better: 800, best: 1200 }, tierBreakdown: { better: { labor: 500, mat: 300, hrs: 8 } }, acceptedTier: "better", changeOrders: [co({ status: "approved" })] };
  test("a tiered row keeps them", () => {
    expect(tierRowTotals(blob)).toEqual({ total: 1040, total_labor: 680, total_mat: 360, total_hrs: 10 });
  });
  test("a quote signed after the fact keeps them", () => {
    const { patch } = applyApproval({ status: "scheduled", total: 1040, rooms: JSON.stringify({ ...blob, acceptedTier: undefined }) }, { signature: "Ben", tier: "better", nowIso: NOW, via: "in_person" });
    expect(patch.total).toBe(1040);
    expect(patch.total_hrs).toBe(10);
  });
});

test("a customer sees only what was sent or decided, without the office's numbers", () => {
  const rooms = JSON.stringify({ jobNotes: "keep", changeOrders: [
    co({ status: "draft", id: "d" }), co({ status: "void", id: "v" }),
    co({ status: "approved", id: "a", created_by: "Alex", approval: { via: "phone", signer: "Ben", by: "Sam" } }),
    co({ status: "sent", id: "s" }),
  ] });
  const out = JSON.parse(customerChangeOrders(rooms));
  expect(out.jobNotes).toBe("keep");
  expect(out.changeOrders.map((c: ChangeOrder) => c.id)).toEqual(["a", "s"]);
  expect(out.changeOrders[0]).toEqual({ id: "a", n: 1, title: "Replace rotted fascia", amount: 240, status: "approved", created_at: NOW, approval: { via: "phone", signer: "Ben" } });
  expect(customerChangeOrders("{bad")).toBe("{bad");
  expect(customerChangeOrders({ a: 1 })).toEqual({ a: 1 });
});

test("amount wording", () => {
  expect(coAmountText(240)).toBe("+$240.00");
  expect(coAmountText(-60)).toBe("−$60.00 credit");
});
