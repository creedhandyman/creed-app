import { findingsIn, hasQuotableWork } from "@/lib/inspection-findings";

const clean = [{ items: [{ condition: "S" }, { condition: "S", notes: "  " }] }, { items: [] }];

test("a clean inspection has no findings and nothing to quote", () => {
  expect(findingsIn(clean)).toBe(0);
  expect(hasQuotableWork(clean)).toBe(false);
  expect(hasQuotableWork([])).toBe(false);
  expect(hasQuotableWork(null)).toBe(false);
});

test("a Fair / Poor / Damaged item is a finding and quotable", () => {
  const r = [{ items: [{ condition: "S" }, { condition: "f" }, { condition: "D" }] }];
  expect(findingsIn(r)).toBe(2);
  expect(hasQuotableWork(r)).toBe(true);
});

test("an OK item with a note is quotable but is not a finding", () => {
  const r = [{ items: [{ condition: "S", notes: "needs cleaning" }] }];
  expect(findingsIn(r)).toBe(0);
  expect(hasQuotableWork(r)).toBe(true);
  expect(hasQuotableWork([{ items: [{ condition: "S", comment: "scuffed" }] }])).toBe(true);
});
