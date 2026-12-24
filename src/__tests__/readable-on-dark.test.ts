import { contrastOnDark, readableOnDark } from "@/lib/brand";
import { statusColor } from "@/lib/status";

test("every status color and a dark brand color read as small text on the dark customer pages", () => {
  const colors = ["lead", "quoted", "accepted", "scheduled", "active", "complete", "invoiced", "paid"].map((s) => statusColor(s));
  for (const c of [...colors, "#001433", "#000000", "#2E75B6"]) expect(contrastOnDark(readableOnDark(c))).toBeGreaterThanOrEqual(4.5);
});
test("a color that already reads well is left alone", () => {
  expect(readableOnDark("#ffcc00")).toBe("#ffcc00");
  expect(readableOnDark("#888")).toBe("#888"); // not a 6-digit color: untouched
});
