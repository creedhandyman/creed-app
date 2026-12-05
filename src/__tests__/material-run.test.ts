jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));

import { jobShopList, materialRun, runText } from "@/lib/material-run";
import { readWorkRooms } from "@/lib/quote-blob";

const item = (id: string, detail: string, mats: { n: string; c: number }[], tiers?: string[]) =>
  ({ id, detail, comment: "", condition: "P", laborHrs: 1, materials: mats, ...(tiers ? { tiers } : {}) });

describe("readWorkRooms (2.0 roadmap: crew buys only the accepted option)", () => {
  const blob = { tieredQuote: true, acceptedTier: "better", tierTotals: { base: 1, better: 2, best: 3 }, rooms: [{ name: "Plumbing", items: [
    item("1", "Faucet", [{ n: "Mid faucet", c: 120 }], ["better"]),
    item("2", "Valve", [{ n: "Pressure-balance valve", c: 180 }], ["best"]),
  ] }] };
  it("keeps the accepted option's lines only", () => {
    expect(readWorkRooms(blob as never).flatMap((r) => r.items.map((i) => i.id))).toEqual(["1"]);
  });
  it("a plain quote keeps every line", () => {
    expect(readWorkRooms({ rooms: blob.rooms } as never).flatMap((r) => r.items.map((i) => i.id))).toEqual(["1", "2"]);
  });
  it("Work mode's guide uses it", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "components", "screens", "WorkVision.tsx"), "utf8");
    expect(src).toContain("makeGuide(readWorkRooms(jobData)");
  });
});

describe("materialRun", () => {
  const jobA = { id: "a", property: "12 Elm St", rooms: JSON.stringify({ rooms: [{ name: "Electrical", items: [item("1", "Outlet", [{ n: "GFCI outlet", c: 22 }])] }] }) };
  const jobB = { id: "b", property: "4 Oak Ave", rooms: JSON.stringify({
    rooms: [{ name: "Electrical", items: [item("1", "Outlet", [{ n: "GFCI Outlet", c: 22 }])] }, { name: "Painting", items: [item("2", "Patch", [{ n: "Spackle", c: 9 }])] }],
    customShop: [{ n: "Drop cloth", c: 12, trade: "Added on site" }],
  }) };
  it("merges the same item across jobs and names both", () => {
    const run = materialRun([jobA, jobB]);
    const gfci = run.lines.find((l) => /gfci/i.test(l.n))!;
    expect(gfci.jobs).toEqual(["12 Elm St", "4 Oak Ave"]);
    expect(gfci.c).toBe(44);
    expect(run.lines.some((l) => l.n === "Drop cloth")).toBe(true);
    expect(run.jobs).toBe(2);
  });
  it("items checked off on a job are already bought", () => {
    const list = jobShopList(jobA);
    expect(list.length).toBeGreaterThan(0);
    const key = `${list[0].n.toLowerCase().trim()}|||${(list[0].room || "").toLowerCase().trim()}|||${(list[0].trade || "").toLowerCase().trim()}`;
    const bought = { ...jobA, rooms: JSON.stringify({ ...JSON.parse(jobA.rooms), checkedShop: [key] }) };
    expect(jobShopList(bought)).toEqual([]);
  });
  it("text to paste groups by trade", () => {
    const txt = runText(materialRun([jobA, jobB]), "Material run");
    expect(txt).toMatch(/^Material run/);
    expect(txt).toContain("(2 jobs)");
  });
});

describe("material run on the owner's day card", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const read = (f: string) => require("fs").readFileSync(require("path").join(__dirname, "..", "components", f), "utf8");
  it("today's open stops and tomorrow's stops each get a row", () => {
    const src = read("DayCards.tsx");
    expect(src).toContain('<MaterialRunRow stops={stops.filter((s) => s.state !== "done")}');
    expect(src).toContain("<MaterialRunRow stops={tomorrowStops}");
  });
  it("the sheet shares the same text runText builds", () => {
    expect(read("MaterialRunSheet.tsx")).toContain("runText(run, title)");
  });
});
