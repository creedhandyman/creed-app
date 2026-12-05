import { isManagerAccount, openWork, openStage, searchProperties, workOrderNumber } from "@/lib/portal-manager";

const job = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, status, created_at: `2026-11-${id.padStart(2, "0")}`, ...extra });

describe("portal manager view (2.0 roadmap: Keyrenter / GRID)", () => {
  it("switches on for a customer with several properties", () => {
    expect(isManagerAccount(3)).toBe(false);
    expect(isManagerAccount(4)).toBe(true);
  });

  it("open work: most active first, unsigned quotes and invoices left to Needs your attention", () => {
    const rows = openWork([
      job("1", "paid"),
      job("2", "lead"),
      job("3", "quoted"),
      job("4", "quoted", { client_signature: "x" }),
      job("5", "scheduled", { job_date: "2026-12-09" }),
      job("6", "scheduled", { job_date: "2026-12-07" }),
      job("7", "active"),
      job("8", "complete"),
      job("9", "invoiced"),
      job("10", "active", { archived: true }),
    ]);
    expect(rows.map((r) => r.job.id)).toEqual(["7", "6", "5", "4", "2", "8"]);
    expect(openStage(job("4", "accepted"))).toBe("approved");
  });

  it("finds a property by address words or the WO number", () => {
    const groups = [
      { display: "1436 N Fairmount, Wichita", jobs: [job("1", "lead", { rooms: JSON.stringify({ appfolioWorkOrderNumber: "153239-1" }) })] },
      { display: "1432 N Fairmount, Wichita", jobs: [job("2", "lead")] },
      { display: "151 N Gow St", jobs: [] },
    ];
    expect(searchProperties(groups, "fairmount").length).toBe(2);
    expect(searchProperties(groups, "1432 fairmount").map((g) => g.display)).toEqual(["1432 N Fairmount, Wichita"]);
    expect(searchProperties(groups, "153239").map((g) => g.display)).toEqual(["1436 N Fairmount, Wichita"]);
    expect(searchProperties(groups, "  ").length).toBe(3);
    expect(workOrderNumber(groups[1].jobs[0])).toBe("");
  });

  it("the portal page uses it", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "app", "portal", "page.tsx"), "utf8");
    expect(src).toContain("isManagerAccount(groups.length) && <ManagerArea");
    expect(src).toContain("foldPaid");
  });
});
