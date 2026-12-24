import { usd, usdCents } from "@/lib/money";

describe("usd", () => {
  it("always shows the comma and both cents", () => {
    expect(usd(8622.5)).toBe("$8,622.50");
    expect(usd(13860)).toBe("$13,860.00");
    expect(usd(1234567.891)).toBe("$1,234,567.89");
    expect(usd(0.1 + 0.2)).toBe("$0.30");
  });
  it("puts the minus in front of the dollar sign, and never shows -$0.00", () => {
    expect(usd(-40)).toBe("-$40.00");
    expect(usd(-0.001)).toBe("$0.00");
  });
  it("shows a missing or broken number as $0.00", () => {
    expect(usd(null)).toBe("$0.00");
    expect(usd(undefined)).toBe("$0.00");
    expect(usd(NaN)).toBe("$0.00");
    expect(usd(Infinity)).toBe("$0.00");
  });
  it("shows the same cents the card is charged", () => {
    for (const n of [1.005, 2.675, 4311.255, 19.999]) expect(usd(n)).toBe(usdCents(Math.round(n * 100)));
  });
});
