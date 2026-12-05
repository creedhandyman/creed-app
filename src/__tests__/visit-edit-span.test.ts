import { editedVisitEnd } from "@/lib/day-plan";
import { readFileSync } from "fs";
import { join } from "path";

describe("editedVisitEnd (2.0 sweep: moving a multi-day visit keeps its length)", () => {
  const monWed = { sched_date: "2026-12-07", end_date: "2026-12-09" };
  it("moving the start alone shifts the end with it", () => {
    expect(editedVisitEnd(monWed, "2026-12-10", "2026-12-09")).toBe("2026-12-12");
    expect(editedVisitEnd(monWed, "2026-12-03", "2026-12-09")).toBe("2026-12-05");
  });
  it("an end the person changed is used as given", () => {
    expect(editedVisitEnd(monWed, "2026-12-07", "2026-12-08")).toBe("2026-12-08");
    expect(editedVisitEnd(monWed, "2026-12-10", "2026-12-11")).toBe("2026-12-11");
    expect(editedVisitEnd(monWed, "2026-12-07", null)).toBeNull();
  });
  it("one-day visits and new visits", () => {
    expect(editedVisitEnd({ sched_date: "2026-12-07" }, "2026-12-08", null)).toBeNull();
    expect(editedVisitEnd(null, "2026-12-08", "2026-12-10")).toBe("2026-12-10");
    expect(editedVisitEnd(null, "2026-12-08", "2026-12-08")).toBeNull();
  });
  it("Schedule uses it when saving", () => {
    const src = readFileSync(join(__dirname, "..", "components", "screens", "Schedule.tsx"), "utf8");
    expect(src).toContain("const endDate = editedVisitEnd(editSched, dropTarget, endTarget);");
  });
});
