/**
 * 2.0 sweep: a quote sent as ONE option printed that option alone until the
 * customer signed, then the signed PDF showed all three options (Good /
 * Better / Best) the customer never saw.
 */
import { jobQuotePdfHtml } from "@/lib/quote-pdf";

const rooms = [{ name: "Bath", items: [
  { id: "1", detail: "Basic faucet swap", comment: "", condition: "P", laborHrs: 1, materials: [], tiers: ["base"] },
  { id: "2", detail: "Mid faucet with drain", comment: "", condition: "P", laborHrs: 2, materials: [], tiers: ["better"] },
  { id: "3", detail: "Premium faucet and valve", comment: "", condition: "P", laborHrs: 3, materials: [], tiers: ["best"] },
] }];
const blob = (extra: Record<string, unknown>) => JSON.stringify({ rooms, tieredQuote: true, sentTier: "better", tierTotals: { base: 70, better: 140, best: 210 }, ...extra });
const job = (extra: Record<string, unknown>, sig?: string) =>
  ({ id: "j1", property: "12 Elm St", client: "Dana", rooms: blob(extra), total: 140, total_labor: 140, total_mat: 0, total_hrs: 2, client_signature: sig, status: sig ? "accepted" : "quoted" }) as never;
const org = { name: "Creed", default_rate: 70 };

describe("PDF of a quote sent as one option", () => {
  it("unsigned: only that option", () => {
    const html = jobQuotePdfHtml(job({}), org);
    expect(html).toContain("Mid faucet with drain");
    expect(html).not.toContain("Premium faucet and valve");
  });
  it("signed: still only that option", () => {
    const html = jobQuotePdfHtml(job({ acceptedTier: "better" }, "data:image/png;base64,AAAA"), org);
    expect(html).toContain("Mid faucet with drain");
    expect(html).not.toContain("Basic faucet swap");
    expect(html).not.toContain("Premium faucet and valve");
  });
});
