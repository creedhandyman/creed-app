/**
 * 2.0 roadmap: a return receipt (negative grand total) whose lines the scan
 * read as positive prices taught the returned items as purchases.
 */
import { isReturnReceipt, learnableItems } from "@/lib/receipt-lines";
import { readFileSync } from "fs";
import { join } from "path";

const items = [{ name: "2X4X8 SPF #2", product: "2 in. x 4 in. x 8 ft. stud", qty: 10, price: 38.5 }];

describe("return receipts teach nothing", () => {
  it("a negative total is a return", () => {
    expect(isReturnReceipt({ total: -42.1 })).toBe(true);
    expect(isReturnReceipt({ total: 42.1 })).toBe(false);
    expect(isReturnReceipt({})).toBe(false);
  });
  it("no learnable lines from a return, even when the lines read positive", () => {
    expect(learnableItems({ vendor: "Home Depot", items, total: -42.1 })).toEqual([]);
    expect(learnableItems({ vendor: "Home Depot", items, total: 42.1 }).length).toBe(1);
  });
  it("the log route and every caller pass the total", () => {
    const r = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
    expect(r("app/api/receipts/log-items/route.ts")).toContain('skipped: "return"');
    expect(r("components/ReceiptScanSheet.tsx")).toContain("logReceiptItems({ vendor, items, date: rdate, total: amt }");
    expect(r("components/screens/WorkVision.tsx")).toContain("learnFromReceipt({ vendor, items, total }");
  });
});
