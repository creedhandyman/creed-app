import { jobMargin } from "@/lib/job-margin";

const NOW = Date.parse("2026-12-02T18:00:00Z");
const job = (over: Record<string, unknown> = {}) => ({ total: 1000, total_labor: 600, total_mat: 300, total_hrs: 10, rooms: "{}", ...over });
const rates = new Map([["u1", 25], ["u2", 0]]);
const tasks = (done: number, total: number) => JSON.stringify({ workOrder: Array.from({ length: total }, (_, i) => ({ done: i < done })) });

describe("jobMargin", () => {
  test("under 80% of both is ok", () => {
    const m = jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 5, amount: 125 }], receipts: [{ amount: 100 }], rates, now: NOW });
    expect(m.hours).toMatchObject({ quoted: 10, actual: 5, state: "ok" });
    expect(m.materials).toMatchObject({ quoted: 300, actual: 100, state: "ok" });
    expect(m.state).toBe("ok");
    expect(m.profit).toBe(775);
    expect(m.show).toBe(true);
  });

  test("80% used warns before the job is over; past 100% is over", () => {
    expect(jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 8 }], rates, now: NOW }).hours.state).toBe("warn");
    expect(jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 10 }], rates, now: NOW }).hours.state).toBe("warn");
    expect(jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 10.5 }], rates, now: NOW }).hours.state).toBe("over");
  });

  test("the worse measure decides the job's state", () => {
    const m = jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 2 }], receipts: [{ amount: 250 }, { amount: 90 }], rates, now: NOW });
    expect(m.hours.state).toBe("ok");
    expect(m.materials.state).toBe("over");
    expect(m.state).toBe("over");
  });

  test("a shift still open counts up to now, at the person's rate", () => {
    const start = new Date(NOW - 3 * 3_600_000).toISOString();
    const m = jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 0, start_time: start, end_time: "" }], rates, now: NOW });
    expect(m.hours.actual).toBe(3);
    expect(m.openHrs).toBe(3);
    expect(m.laborCost).toBe(75);
  });

  test("a forgotten clock-out is capped", () => {
    const start = new Date(NOW - 80 * 3_600_000).toISOString();
    const m = jobMargin({ job: job({ total_hrs: 40 }), entries: [{ user_id: "u1", hours: 0, start_time: start }], rates, now: NOW });
    expect(m.hours.actual).toBe(16);
  });

  test("refunds subtract from materials", () => {
    const m = jobMargin({ job: job(), receipts: [{ amount: 200 }, { amount: -50 }], rates, now: NOW });
    expect(m.materials.actual).toBe(150);
  });

  test("pace: half the hours used with a quarter of the work done warns", () => {
    const m = jobMargin({ job: job({ rooms: tasks(2, 8) }), entries: [{ user_id: "u1", hours: 5 }], rates, now: NOW });
    expect(m.projectedHrs).toBe(20);
    expect(m.hours.state).toBe("warn");
    expect(m.pace).toBe(true);
  });

  test("pace stays quiet when on track, with few tasks, or with little ticked", () => {
    expect(jobMargin({ job: job({ rooms: tasks(4, 8) }), entries: [{ user_id: "u1", hours: 5 }], rates, now: NOW }).hours.state).toBe("ok");
    expect(jobMargin({ job: job({ rooms: tasks(1, 2) }), entries: [{ user_id: "u1", hours: 7 }], rates, now: NOW }).pace).toBe(false);
    expect(jobMargin({ job: job({ rooms: tasks(1, 8) }), entries: [{ user_id: "u1", hours: 5 }], rates, now: NOW }).pace).toBe(false);
  });

  test("no rate means $0 labor, counted as unrated hours", () => {
    const m = jobMargin({ job: job(), entries: [{ user_id: "u2", hours: 4 }], rates, now: NOW });
    expect(m.laborCost).toBe(0);
    expect(m.unratedHrs).toBe(4);
  });

  test("recovered paid hours are added", () => {
    const m = jobMargin({ job: job(), entries: [{ user_id: "u1", hours: 2, amount: 50 }], recovered: { hrs: 3, cost: 75 }, rates, now: NOW });
    expect(m.hours.actual).toBe(5);
    expect(m.laborCost).toBe(125);
  });

  test("nothing quoted: no bar, no profit", () => {
    const m = jobMargin({ job: { rooms: "{}" }, entries: [{ user_id: "u1", hours: 2 }], rates, now: NOW });
    expect(m.hours.state).toBe("none");
    expect(m.state).toBe("none");
    expect(m.profit).toBeNull();
    expect(m.show).toBe(false);
  });

  test("quoted but nothing used yet: nothing to draw", () => {
    expect(jobMargin({ job: job(), rates, now: NOW }).show).toBe(false);
  });

  test("bad rooms data never throws", () => {
    expect(() => jobMargin({ job: job({ rooms: "{not json" }), entries: [{ hours: 1 }], now: NOW })).not.toThrow();
  });
});
