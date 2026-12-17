jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));

import { jobShopList, materialRun, runText, keysByJob, nextCheckedShop, type RunJob, type RunLine } from "@/lib/material-run";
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

describe("marking a run picked up (multi-day jobs stop repeating it)", () => {
  const job606 = { id: "606", property: "2616 S Oliver 606", rooms: JSON.stringify({ rooms: [
    { name: "Electrical", items: [item("1", "Outlet", [{ n: "GFCI outlet", c: 22 }])] },
    { name: "Painting", items: [item("2", "Patch", [{ n: "Spackle", c: 9 }])] },
  ] }) };
  const other = { id: "b", property: "4 Oak Ave", rooms: JSON.stringify({ rooms: [{ name: "Electrical", items: [item("1", "Outlet", [{ n: "GFCI Outlet", c: 22 }])] }] }) };
  /** Apply the sheet's write (nextCheckedShop on each job's blob). */
  const apply = (jobs: (RunJob & { rooms: string })[], lines: RunLine[], on: boolean) => {
    const byJob = keysByJob(lines);
    return jobs.map((j) => {
      const keys = byJob.get(j.id);
      if (!keys) return j;
      const blob = JSON.parse(j.rooms);
      const next = nextCheckedShop(blob.checkedShop, keys, on);
      return next ? { ...j, rooms: JSON.stringify({ ...blob, checkedShop: next }) } : j;
    });
  };

  it("lines carry the job + Guide key they came from; a merged line names both jobs", () => {
    const run = materialRun([job606, other]);
    const gfci = run.lines.find((l) => /gfci/i.test(l.n))!;
    expect(gfci.refs.map((r) => r.job)).toEqual(["606", "b"]);
    expect(run.pickedUp).toEqual([]);
  });
  it("mark all picked up empties the run, so the next day shows nothing for that job", () => {
    const after = apply([job606], materialRun([job606]).lines, true);
    const run = materialRun(after);
    expect(run.lines).toEqual([]);
    expect(run.jobs).toBe(0);
    // makeGuide may rename a line (Spackle → Patching Supplies), so count, don't name
    expect(run.pickedUp.length).toBe(materialRun([job606]).lines.length);
    // the Guide tab's own list agrees
    expect(jobShopList(after[0])).toEqual([]);
  });
  it("one job's share leaves the other job's items on the run", () => {
    const run = materialRun([job606, other]);
    const mine = run.lines.map((l) => ({ ...l, refs: l.refs.filter((r) => r.job === "606") })).filter((l) => l.refs.length);
    const after = materialRun(apply([job606, other], mine, true));
    expect(after.lines.length).toBe(1);
    expect(after.lines[0].n).toMatch(/gfci/i);
    expect(after.lines[0].jobs).toEqual(["4 Oak Ave"]);
  });
  it("undo puts the items back and keeps other ticks", () => {
    const pre = { ...job606, rooms: JSON.stringify({ ...JSON.parse(job606.rooms), checkedShop: ["drill bits|||x|||y"] }) };
    const marked = apply([pre], materialRun([pre]).lines, true);
    const undone = apply(marked, materialRun(marked).pickedUp, false);
    expect(materialRun(undone).lines.length).toBe(materialRun([pre]).lines.length);
    expect(JSON.parse(undone[0].rooms).checkedShop).toEqual(["drill bits|||x|||y"]);
  });
  it("nextCheckedShop is null when nothing changes", () => {
    expect(nextCheckedShop(["a"], ["a"], true)).toBeNull();
    expect(nextCheckedShop(["a"], ["b"], false)).toBeNull();
    expect(nextCheckedShop(undefined, ["a"], true)).toEqual(["a"]);
  });
  it("the sheet writes Guide ticks through patchBlob and the row hides once all are picked up", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const read = (f: string) => require("fs").readFileSync(require("path").join(__dirname, "..", "components", f), "utf8");
    const sheet = read("MaterialRunSheet.tsx");
    expect(sheet).toContain("patchBlob(jobId");
    expect(sheet).toContain("{ checkedShop: next }");
    expect(read("DayCards.tsx")).toContain("if (!n && !open) return null;");
  });
});
