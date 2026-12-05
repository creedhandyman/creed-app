import { coveredDays, updatedNote } from "@/lib/agent/plan";

describe("schedule_job on a day already on the calendar (2.0 sweep)", () => {
  const old = "🕐 08:00 · 👷 Ann · gate code 1234";
  it("'make it 10am' keeps the crew and the note", () => {
    expect(updatedNote(old, { time: "10:00", crew: [], note: "" })).toBe("🕐 10:00 · 👷 Ann · gate code 1234");
  });
  it("only the given parts replace the visit's own", () => {
    expect(updatedNote(old, { time: "", crew: ["Bo"], note: "" })).toBe("🕐 08:00 · 👷 Bo · gate code 1234");
    expect(updatedNote(old, { time: "", crew: [], note: "bring ladder" })).toBe("🕐 08:00 · 👷 Ann · bring ladder");
  });
  it("a day inside a multi-day visit is covered (no second row); its start day updates in place", () => {
    const have = [{ id: 7, sched_date: "2026-12-07", end_date: "2026-12-09", note: old }];
    const m = coveredDays(["2026-12-07", "2026-12-08", "2026-12-10"], have);
    expect(m.get("2026-12-07")).toEqual({ id: 7, note: old });
    expect(m.get("2026-12-08")).toBeNull();
    expect(m.has("2026-12-08")).toBe(true);
    expect(m.has("2026-12-10")).toBe(false);
  });
});
