import { jobCautions, readJobFacts, isOptionLine, descriptionNeedsBuildYear, readBuildYearAnswer, type JobFacts } from "../lib/cautions";

const line = (detail: string, name = "Main") => ({ name, items: [{ detail }] });
const ids = (rooms: { name: string; items: { detail: string }[] }[], facts: JobFacts = {}) =>
  jobCautions(rooms, facts).cautions.map((c) => c.id);

// Grid 603-605 (job 8dc54a9a, Nov 30 2026): the old checklist asked "built
// before 1978?" four times and offered "Haul away old entry door" on three
// door-sweep lines.
const grid = [
  { name: "Suite 603", items: [
    { detail: "603 — Exterior storefront door, 36 in: new aluminum brush door sweep (side and top weatherstrip are OK)" },
    { detail: "603 — Swap all beige devices and plates to white: 4 switches, 21 outlets, 6 data plates, 1 blank, and a new GFCI at the bath sink" },
    { detail: "603 — Utility ceiling at the furnace flue, after Grid's roofer seals the flue: cut out the damaged ceiling (about 2'6\" x 2'), new drywall, tape, stain-block prime, retexture to match, paint" },
    { detail: "603/604 — Door between 603 and 604 at the existing opening: reuse the existing jamb, frame in a small section of wall, small drywall patch, fit and hang a 36 in solid-core door slab, touch up casing" },
  ] },
  { name: "Suite 604", items: [
    { detail: "604 — Exterior storefront door, 36 in: new aluminum brush door sweep; remove the double-keyed deadbolt cylinder on the inside and install a thumb-turn, matching 603" },
  ] },
  { name: "Suite 605", items: [
    { detail: "605 — Exterior storefront door, 36 in: new aluminum brush door sweep; remove the double-keyed deadbolt cylinder on the inside and install a thumb-turn, matching 603" },
    { detail: "605 — Flue leak ceiling patch in the large office, after Grid's roofer seals the flue: cut out the damaged section (about 4 x 2 ft), new drywall, tape, stain-block prime, retexture, paint" },
  ] },
  { name: "All suites 603-605", items: [
    { detail: "603-605 — Window shades, all 7: remove, tag each to its window, send out for professional cleaning, reinstall" },
  ] },
  { name: "Options and notes ($0, not in total)", items: [
    { detail: "604/605 — Option, split 605 from 604: close off the hallway with a partition wall and a 32 in door" },
    { detail: "603-605 — Roof: Grid's roofer seals both furnace flues at the roof first" },
  ] },
];

describe("jobCautions on the Grid 603-605 quote", () => {
  it("shows each caution once, and asks the build year once", () => {
    const v = jobCautions(grid);
    expect(v.askBuildYear).toBe(true);
    const list = v.cautions.map((c) => c.id);
    expect(new Set(list).size).toBe(list.length);
    expect(list).toEqual(["lead", "asbestos", "electrical", "mold"]);
  });

  it("never offers template items (no haul-away, no door finish)", () => {
    const text = JSON.stringify(jobCautions(grid));
    expect(text).not.toMatch(/haul/i);
    expect(text).not.toMatch(/entry door/i);
  });

  it("lists where each caution comes from", () => {
    const lead = jobCautions(grid).cautions.find((c) => c.id === "lead");
    expect(lead?.from).toEqual(["603", "605"]);
    expect(lead?.ifOld).toBe(true);
  });

  it("drops lead but keeps asbestos when built 1978 or newer", () => {
    const v = jobCautions(grid, { builtBefore1978: "no" });
    expect(v.askBuildYear).toBe(false);
    expect(v.cautions.map((c) => c.id)).toEqual(["asbestos", "electrical", "mold"]);
  });

  it("keeps asbestos independent of the lead-paint cutoff", () => {
    const rooms = [line("Hall — Remove sheet vinyl")];
    for (const facts of [{}, { builtBefore1978: "no" as const }]) {
      const v = jobCautions(rooms, facts);
      expect(v.askBuildYear).toBe(false);
      expect(v.cautions.map((c) => ({ id: c.id, ifOld: c.ifOld }))).toEqual([
        { id: "asbestos", ifOld: false },
      ]);
    }
  });

  it("keeps them without the 'if' when built before 1978", () => {
    const v = jobCautions(grid, { builtBefore1978: "yes" });
    expect(v.askBuildYear).toBe(false);
    expect(v.cautions.find((c) => c.id === "lead")?.ifOld).toBe(false);
  });

  it("hides a caution the owner marked OK", () => {
    expect(ids(grid, { builtBefore1978: "no", cautionsOk: ["electrical"] })).toEqual(["asbestos", "mold"]);
  });

  it("ignores $0 option and note lines", () => {
    expect(ids([line("605 — Option: tear out the bath tile and install sheet vinyl", "Main")])).toEqual([]);
    expect(isOptionLine("Options and notes ($0, not in total)", "603 — Roof: roofer seals the flue")).toBe(true);
  });
});

describe("what triggers a caution", () => {
  it.each<[string, string[]]>([
    ["Bedroom 2 — Replace door", []],
    ["Bath — Repair/replace leaking faucet", []],
    ["Bath — Re-caulk tub", []],
    ["Kitchen — Replace gas water heater, 40 gal", ["gas"]],
    ["Yard — Dig 6 post holes and set fence posts in concrete", ["dig"]],
    ["Exterior — Clean gutters on the two-story side", ["height"]],
    ["Living room — Remove the wall between kitchen and living room, install header", ["lead", "wall"]],
    ["Bath — Tear out the old floor tile and install LVP", ["asbestos", "silica"]],
    ["Hall — Scrape popcorn ceiling and retexture", ["lead", "asbestos"]],
    ["Kitchen — Replace 3 old windows with vinyl", ["lead"]],
    ["Bath — Install new vanity light fixture", ["electrical"]],
  ])("%s", (detail, expected) => {
    expect(ids([line(detail)])).toEqual(expected);
  });
});

describe("job facts", () => {
  it("reads saved facts and the AppFolio pre-1978 flag", () => {
    expect(readJobFacts({ builtBefore1978: "no" })).toEqual({ builtBefore1978: "no" });
    expect(readJobFacts(undefined, { pre1978: true })).toEqual({ builtBefore1978: "yes" });
    // AppFolio's false only means "not flagged".
    expect(readJobFacts(undefined, { pre1978: false })).toEqual({});
    expect(readJobFacts({ builtBefore1978: "maybe", cautionsOk: ["lead", 3, "lead"] })).toEqual({ cautionsOk: ["lead"] });
  });

  it("asks the build year at the start only when the work could touch old materials", () => {
    expect(descriptionNeedsBuildYear("Patch drywall and paint the bedroom")).toBe(true);
    expect(descriptionNeedsBuildYear("Replace bathroom faucet")).toBe(false);
    expect(descriptionNeedsBuildYear("")).toBe(false);
  });

  it("reads the build-year answer", () => {
    expect(readBuildYearAnswer("Yes")).toBe("yes");
    expect(readBuildYearAnswer("No — 1985")).toBe("no");
    expect(readBuildYearAnswer("Not sure")).toBeUndefined();
    expect(readBuildYearAnswer("")).toBeUndefined();
  });
});
