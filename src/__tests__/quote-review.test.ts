/**
 * Quote review nets (lib/quote-review.ts), built from the Emporia make-ready
 * review (Keyrenter, QT-E923A1, Dec 2026). Each case is a miss that shipped
 * in that AI draft.
 */
jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
import type { Room, RoomItem, InspectionRoom } from "@/lib/types";
import {
  applyMultiDayTravel,
  consolidateSuppliesLines,
  daysOnSite,
  ensureHazardTestingNote,
  findingWords,
  gallonsOf,
  paintGallons,
  pseudoRoomCovered,
  quoteReviewNotes,
} from "@/lib/quote-review";
import { AI_SYSTEM_PROMPT_BASE, validateQuote } from "@/lib/parser";

let n = 0;
const item = (detail: string, laborHrs: number, materials: { n: string; c: number; qty?: number }[], extra: Partial<RoomItem> = {}): RoomItem => ({
  id: `t${++n}`,
  detail,
  condition: "P",
  comment: "",
  laborHrs,
  materials,
  ...extra,
});
const insp = (name: string, items: [string, string][], sqft = 0): InspectionRoom => ({
  name,
  sqft,
  items: items.map(([nm, condition]) => ({ name: nm, condition, notes: "", photos: [] })),
});

describe("supplies lines: one per kind per job", () => {
  it("keeps the larger of two batches' painting supplies lines", () => {
    const rooms: Room[] = [{
      name: "Painting",
      items: [
        item("Whole Property — Painting Supplies", 0, [{ n: "Tape, rollers, drop cloths", c: 40 }]),
        item("Kitchen — Repaint walls", 4, [{ n: "Wall paint (gal)", c: 28 }]),
        item("Whole Property — Painting Supplies", 0, [{ n: "Tape, rollers, drop cloths", c: 40 }, { n: "Spackle", c: 10 }]),
      ],
    }];
    const out = consolidateSuppliesLines(rooms);
    expect(out.removed).toEqual(["Whole Property — Painting Supplies"]);
    const supplies = out.rooms[0].items.filter((it) => /Supplies/.test(it.detail));
    expect(supplies).toHaveLength(1);
    expect(supplies[0].materials.map((m) => m.n)).toContain("Spackle");
  });

  it("validateQuote merges them on fresh AI output but not on a reviewed quote", () => {
    const make = (): Room[] => [{
      name: "Painting",
      items: [
        item("Whole Property — Painting Supplies", 0, [{ n: "Tape and rollers", c: 40 }], { condition: "-" }),
        item("Whole Property — Painting Supplies", 0, [{ n: "Tape and rollers", c: 40 }, { n: "Spackle", c: 10 }], { condition: "-" }),
      ],
    }];
    const count = (rooms: Room[]) => rooms.flatMap((r) => r.items).filter((it) => /Supplies/.test(it.detail)).length;
    expect(count(validateQuote(make()))).toBe(1);
    expect(count(validateQuote(make(), { skipCaps: true, mergeSupplies: true }))).toBe(1);
    expect(count(validateQuote(make(), { skipCaps: true, keepDuplicates: true }))).toBe(2);
  });
});

describe("damaged-room safety net and checklist pseudo-rooms", () => {
  const quote: Room[] = [{ name: "General", items: [item("Whole Property — Install fire extinguisher", 0.3, [{ n: "Fire extinguisher (ABC)", c: 25 }])] }];

  it("a Compliance room is covered when its findings are named on Whole Property lines", () => {
    expect(pseudoRoomCovered(insp("Compliance", [["Breaker Panel", "F"], ["Fire Extinguisher", "P"]]), quote)).toBe(true);
  });
  it("is not covered when a finding has no line", () => {
    expect(pseudoRoomCovered(insp("Compliance", [["Fire Extinguisher", "P"], ["Smoke Detector", "D"]]), quote)).toBe(false);
  });
  it("real rooms never use this shortcut", () => {
    expect(pseudoRoomCovered(insp("Kitchen", [["Fire Extinguisher", "P"]]), quote)).toBe(false);
  });
  it("matches whole words: fireplace work does not cover a missing fire extinguisher", () => {
    const fireplace: Room[] = [{ name: "Carpentry", items: [item("Living Room — Repair fireplace surround", 2, [{ n: "Fireplace trim", c: 40 }])] }];
    expect(pseudoRoomCovered(insp("Compliance", [["Fire Extinguisher", "P"]]), fireplace)).toBe(false);
  });
  it("finding names split into stemmed content words", () => {
    expect(findingWords("Range Hood/Microwave")).toEqual(["range", "hood", "microwave"]);
    expect(findingWords("GFCI Outlets")).toEqual(["gfci", "outlet"]);
  });
});

describe("multi-day travel", () => {
  const job = (travelHrs: number, workHrs: number): Room[] => [
    { name: "Painting", items: [item("Living Room — Repaint walls", workHrs, [{ n: "Wall paint (gal)", c: 56, qty: 2 }])] },
    { name: "General", items: [item("Whole Property — Travel, prep and cleanup", travelHrs, [{ n: "Materials", c: 0 }])] },
  ];

  it("counts days from labor and crew when the AI's estimate is low", () => {
    expect(daysOnSite(job(0.5, 205), 4, 2)).toBe(13);
  });
  it("raises a 0.5h travel line to 0.5h per day on site and flags a missing setup line", () => {
    const out = applyMultiDayTravel(job(0.5, 205), 4, 2);
    const travel = out.rooms[1].items[0];
    expect(travel.laborHrs).toBe(6.5);
    expect(travel.detail).toBe("Whole Property — Travel: about 13 days on site at 0.5 hr a day");
    expect(out.notes.join(" ")).toMatch(/Setup, daily cleanup and final walk/);
    expect(out.rooms.flatMap((r) => r.items)).toHaveLength(2); // nothing added
  });
  it("knows a travel line written with a plain hyphen", () => {
    const rooms: Room[] = [
      { name: "Painting", items: [item("Living Room — Repaint walls", 205, [{ n: "Wall paint (gal)", c: 56, qty: 2 }])] },
      { name: "General", items: [item("Whole Property - Travel to site", 0.5, [{ n: "Materials", c: 0 }])] },
    ];
    expect(daysOnSite(rooms, 4, 2)).toBe(13);
    expect(applyMultiDayTravel(rooms, 4, 2).rooms[1].items[0].laborHrs).toBe(6.5);
  });
  it("never lowers travel and leaves one-day jobs alone", () => {
    expect(applyMultiDayTravel(job(9, 205), 4, 2).rooms[1].items[0].laborHrs).toBe(9);
    const small = applyMultiDayTravel(job(0.5, 6), 1, 1);
    expect(small.rooms[1].items[0].laborHrs).toBe(0.5);
    expect(small.notes).toEqual([]);
  });
});

describe("asbestos / lead paint testing note", () => {
  it("adds a $0 note when the quote mentions asbestos", () => {
    const rooms: Room[] = [{ name: "Painting", items: [item("Living Room — Repaint walls", 5, [{ n: "Wall paint (gal)", c: 56 }], { comment: "Textured finish, suspected asbestos-style." })] }];
    const out = ensureHazardTestingNote(rooms, []);
    expect(out.added).toBe(true);
    const note = out.rooms.flatMap((r) => r.items).find((it) => /testing not included/.test(it.detail))!;
    expect(note.laborHrs).toBe(0);
    expect(note.materials).toEqual([{ n: "Materials", c: 0 }]);
  });
  it("reads the inspection notes and doesn't add twice", () => {
    const room = insp("Bedroom 3", [["Walls/Ceiling", "P"]]);
    room.items[0].notes = "Lead paint testing recommended";
    const once = ensureHazardTestingNote([], [room]);
    expect(once.added).toBe(true);
    expect(ensureHazardTestingNote(once.rooms, [room]).added).toBe(false);
  });
  it("ignores 'lead time'", () => {
    const rooms: Room[] = [{ name: "Carpentry", items: [item("Kitchen — Replace countertop", 6, [{ n: "Quartz", c: 900 }], { comment: "Allow 2 weeks lead time." })] }];
    expect(ensureHazardTestingNote(rooms, []).added).toBe(false);
  });
});

describe("owner review notes", () => {
  it("flags a dump-run line on top of trash-out landfill fees", () => {
    const rooms: Room[] = [{
      name: "General",
      items: [
        item("Living Room — Trash-out", 3, [{ n: "Landfill fee", c: 60 }]),
        item("Bathroom 2 — Trash-out", 1, [{ n: "Dump fee", c: 40 }]),
        item("Whole Property — Dump run", 1.3, [{ n: "Materials", c: 0 }]),
      ],
    }];
    expect(quoteReviewNotes(rooms).join(" ")).toMatch(/Dump fees may be counted twice/);
  });

  it("counts gallons from the name, then qty", () => {
    expect(gallonsOf({ n: "Wall paint (3 gal)" })).toBe(3);
    expect(gallonsOf({ n: "Wall paint (gal)", qty: 2 })).toBe(2);
    expect(gallonsOf({ n: "Primer" })).toBe(1);
  });

  it("flags primer on every room and a repaint line with no paint", () => {
    const rooms: Room[] = [{
      name: "Painting",
      items: [
        item("Kitchen — Patch ceiling and repaint walls", 4, [{ n: "Mud", c: 15 }, { n: "Primer (gal)", c: 22 }]),
        ...["Bedroom 1", "Bedroom 2", "Bedroom 3", "Bedroom 4"].map((r) =>
          item(`${r} — Repaint walls`, 5, [{ n: "Wall paint (gal)", c: 56, qty: 2 }, { n: "Primer (gal)", c: 44, qty: 2 }])),
      ],
    }];
    expect(paintGallons(rooms)).toMatchObject({ wall: 8, primer: 9 });
    const notes = quoteReviewNotes(rooms).join(" ");
    expect(notes).toMatch(/Primer looks high: 9 gal/);
    expect(notes).toMatch(/Kitchen — Patch ceiling and repaint walls: repaint line with no paint/);
  });

  it("flags too much wall paint for a measured room", () => {
    const rooms: Room[] = [{ name: "Painting", items: [item("Dining Room — Repaint walls", 3, [{ n: "Wall paint (gal)", c: 84, qty: 3 }])] }];
    expect(quoteReviewNotes(rooms, [insp("Dining Room", [["Walls/Ceiling", "P"]], 90)]).join(" ")).toMatch(/3 gal of wall paint for about 90 sqft of floor\. About 2 gal is usual/);
  });

  it("flags water damage quoted as caulk only", () => {
    const rooms: Room[] = [{ name: "Plumbing", items: [item("Bathroom 1 — Re-caulk vanity", 0.5, [{ n: "Silicone caulk", c: 6 }], { comment: "Water damage at the back of the vanity cabinet." })] }];
    expect(quoteReviewNotes(rooms).join(" ")).toMatch(/water damage but only caulk/);
  });

  it("lists P/D findings that no line names, and skips cleaning", () => {
    const rooms: Room[] = [{ name: "Painting", items: [item("Kitchen — Repaint walls and ceiling", 4, [{ n: "Wall paint (gal)", c: 28 }])] }];
    const notes = quoteReviewNotes(rooms, [insp("Kitchen", [["Walls/Ceiling", "P"], ["Range Hood/Microwave", "P"], ["Cleaning", "P"], ["Counters", "F"]])]).join(" ");
    expect(notes).toMatch(/Kitchen: Range Hood\/Microwave \(P\)/);
    expect(notes).not.toMatch(/Walls\/Ceiling|Cleaning|Counters/);
  });
});

describe("prompt carries the Emporia rules", () => {
  it.each([
    ["primer is not per room", /PRIMER IS NOT PER ROOM/],
    ["one landfill fee per truckload", /ONE LANDFILL FEE PER TRUCKLOAD/],
    ["missing fixture is an install line", /MISSING fixture rated P or D/],
    ["water damage is a repair line", /WATER DAMAGE to a cabinet/],
    ["testing note", /testing not included/],
  ])("%s", (_name, re) => expect(AI_SYSTEM_PROMPT_BASE).toMatch(re));
});
