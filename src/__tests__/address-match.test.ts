import { sameAddress, streetKey } from "@/lib/agent/customer-match";

describe("sameAddress (2.0 sweep: one row per property)", () => {
  const saved = [
    { id: "a1", street: "1234 N. Main Street", city: "Wichita", zip: "67203" },
    { id: "a2", street: "55 Oak Ave Apt 2", city: "Derby", zip: null },
  ];
  it("folds punctuation and street words", () => {
    expect(streetKey("1234 N. Main Street")).toBe(streetKey("1234 north main st"));
    expect(sameAddress(saved, { street: "1234 north main st", zip: "67203-1111" })?.id).toBe("a1");
    expect(sameAddress(saved, { street: "55 oak avenue unit 2", city: "derby" })?.id).toBe("a2");
  });
  it("another town, another zip, another unit or no house number is a different property", () => {
    expect(sameAddress(saved, { street: "1234 N Main St", city: "Hutchinson" })).toBeNull();
    expect(sameAddress(saved, { street: "1234 N Main St", zip: "67501" })).toBeNull();
    expect(sameAddress(saved, { street: "55 Oak Ave Apt 3" })).toBeNull();
    expect(sameAddress([{ id: "x", street: "Main St" }], { street: "Main St" })).toBeNull();
  });
});
