import { buildJobTimeline, photoTime, timelineClock, timelineDays } from "@/lib/job-timeline";

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const iso = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
const NOW = at(2026, 12, 2, 12);
const photo = (t: number, type: string) => ({ url: `https://x.supabase.co/storage/v1/object/public/photos/${t}_ab12.jpg`, type, label: "" });

test("change orders show when sent and when decided", () => {
  const { buildJobTimeline } = require("@/lib/job-timeline");
  const rooms = JSON.stringify({ changeOrders: [
    { id: "c1", n: 1, title: "Replace rotted fascia", amount: 240, status: "approved", created_at: "2026-12-01T15:00:00Z", sent_at: "2026-12-01T16:00:00Z", decided_at: "2026-12-01T17:00:00Z", approval: { via: "online", signer: "Ben Turner" } },
    { id: "c2", n: 2, title: "Not sent", amount: 0, status: "draft", created_at: "2026-12-01T15:00:00Z" },
  ] });
  const ev = buildJobTimeline({ job: { id: "j", rooms }, now: Date.parse("2026-12-02T00:00:00Z") }).filter((e: { kind: string }) => e.kind === "change_order");
  expect(ev.map((e: { title: string }) => e.title)).toEqual(["Change order approved", "Change order sent"]);
  expect(ev[0].detail).toBe("#1 Replace rotted fascia (+$240.00) · online, by Ben Turner");
});

describe("job timeline", () => {
  const job = {
    id: "j1",
    created_at: iso(2026, 11, 10, 9),
    created_by: "AppFolio (AI assistant)",
    total: 480,
    amount_paid: 480,
    quote_sent_at: iso(2026, 11, 10, 15),
    quote_viewed_at: iso(2026, 11, 11, 8),
    quote_view_count: 3,
    approved_at: iso(2026, 11, 11, 8, 30),
    invoice_sent_at: iso(2026, 11, 20, 17),
    paid_at: iso(2026, 11, 22, 10),
    review_requested_at: iso(2026, 11, 22, 10, 5),
    rooms: JSON.stringify({
      leadDescription: "Leaking faucet", leadSource: "appfolio",
      approval: { at: iso(2026, 11, 11, 8, 30), via: "online", signer: "Dana White", total: 480 },
      photos: [photo(at(2026, 11, 20, 9), "before"), photo(at(2026, 11, 20, 9, 5), "before"), photo(at(2026, 11, 20, 14), "after"), { url: "https://x/no-time.jpg", type: "after" }],
    }),
  };
  const events = buildJobTimeline({
    job, now: NOW,
    shifts: [
      { user_name: "Alex", hours: 3.5, start_time: iso(2026, 11, 20, 8), end_time: iso(2026, 11, 20, 11, 30) },
      { user_name: "Sam", hours: 0, start_time: iso(2026, 12, 2, 11) },
      { user_name: "Jordan", hours: 2, entry_date: "11/21/2026" },
    ],
    receipts: [{ amount: 42.18, receipt_date: "2026-11-20", vendor: "Home Depot" }, { amount: -10, receipt_date: "2026-11-21", note: "returned washer" }],
    visits: [
      { sched_date: "2026-11-20", note: "🕐 08:00 · 👷 Alex" },
      { sched_date: "2026-12-05", note: "👷 Sam" },
      { sched_date: "2026-12-02", note: "" },
    ],
  });
  const titles = events.map((e) => e.title);

  it("puts visits still ahead first, soonest at the top, then newest first", () => {
    expect(events[0]).toMatchObject({ kind: "visit", upcoming: true, timed: false, title: "Visit scheduled" });
    expect(new Date(events[0].at).getDate()).toBe(2); // today, no set time: still ahead
    expect(events[1]).toMatchObject({ kind: "visit", upcoming: true, detail: "no set time · Sam" });
    const rest = events.filter((e) => !e.upcoming).map((e) => e.at);
    expect(rest).toEqual([...rest].sort((a, b) => b - a));
    expect(titles[titles.length - 1]).toBe("Request came in");
  });
  it("tells the quote's story", () => {
    expect(events.find((e) => e.kind === "created")?.detail).toBe("from appfolio · by AppFolio (AI assistant)");
    expect(events.find((e) => e.kind === "quote_sent")?.detail).toBe("$480.00");
    expect(events.find((e) => e.kind === "quote_viewed")?.detail).toBe("opened 3 times, this was the last");
    expect(events.find((e) => e.kind === "approved")?.detail).toBe("by Dana White · signed online · $480.00");
  });
  it("gives one line per shift, an open one says so, hand-entered hours have no clock", () => {
    expect(titles).toContain("Alex worked 3h 30m");
    expect(events.find((e) => e.title === "Sam clocked in")?.detail).toBe("still on the clock");
    expect(events.find((e) => e.title === "Jordan worked 2h")).toMatchObject({ timed: false, detail: "hours entered by hand" });
  });
  it("groups photos by day and kind, and leaves out a photo with no readable time", () => {
    expect(titles).toContain("2 before photos added");
    expect(titles).toContain("1 after photo added");
    expect(events.filter((e) => e.kind === "photos")).toHaveLength(2);
  });
  it("shows receipts, refunds, the invoice, payment and the review ask", () => {
    expect(events.find((e) => e.title === "Receipt $42.18")?.detail).toBe("Home Depot");
    expect(events.find((e) => e.title === "Refund $10.00")?.detail).toBe("returned washer");
    expect(titles).toEqual(expect.arrayContaining(["Invoice sent", "Paid", "Review requested"]));
    expect(events.find((e) => e.kind === "paid")?.detail).toBe("$480.00");
  });
  it("a past visit with a time is a moment that day", () => {
    const v = events.find((e) => e.kind === "visit" && !e.upcoming)!;
    expect(v).toMatchObject({ title: "Visit", timed: true, detail: "Alex" });
    expect(timelineClock(v)).toBe("8:00 AM");
  });
  it("groups under day headers and keeps the order", () => {
    const days = timelineDays(events);
    expect(days.flatMap((d) => d.events)).toEqual(events);
    expect(days[0].label).toMatch(/Dec 2, 2026/);
    expect(new Set(days.map((d) => d.key)).size).toBe(days.length);
  });
  it("an empty or broken job gives an empty timeline, never an error", () => {
    expect(buildJobTimeline({ job: { id: "x", rooms: "not json" }, now: NOW })).toEqual([]);
    expect(buildJobTimeline({ job: { id: "x", created_at: "garbage", rooms: null }, now: NOW, shifts: [{}], receipts: [{}], visits: [{ sched_date: "" }] })).toEqual([]);
  });
  it("reads a photo's time only from a real 13-digit stamp", () => {
    expect(photoTime("https://x/a/1794603327183_v9q8.jpg?token=1")).toBe(1794603327183);
    expect(photoTime("https://x/a/photo_1794603327183.jpg")).toBeNull();
    expect(photoTime("https://x/a/0000000000001_x.jpg")).toBeNull();
    expect(photoTime(null)).toBeNull();
  });
});
