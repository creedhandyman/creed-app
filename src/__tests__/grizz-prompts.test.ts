import { grizzNow, grizzPrompts, GRIZZ_PROMPT_MAX, type GrizzNow } from "@/lib/grizz/prompts";
import { t, setLang } from "@/lib/i18n";

const quiet: GrizzNow = { leads: 0, quotesWaiting: 0, toSchedule: 0, toInvoice: 0, unpaid: 0, onClock: 0, visitsToday: 0, active: 0, hour: 9 };
const busy: GrizzNow = { leads: 3, quotesWaiting: 2, toSchedule: 1, toInvoice: 2, unpaid: 4, onClock: 2, visitsToday: 3, active: 2, hour: 9 };
const k = (s: string) => `grizzChat.p.${s}`;
const PAGES = ["dash", "qf", "jobs", "sched", "time", "workvision", "payroll", "financials", "customers", "ops", "map", "mileage", "texts", "quests", "flip", "more", "troubleshoot", ""];

describe("grizzPrompts", () => {
  test("every tab gets a full, duplicate-free set, busy or quiet", () => {
    for (const page of PAGES) for (const now of [quiet, busy]) {
      const out = grizzPrompts({ page }, now);
      expect(out).toHaveLength(GRIZZ_PROMPT_MAX);
      expect(new Set(out).size).toBe(out.length);
    }
  });

  test("what is happening now on this tab comes first", () => {
    expect(grizzPrompts({ page: "jobs" }, busy)).toEqual([k("leads"), k("toSchedule"), k("toInvoice"), k("owes")]);
    expect(grizzPrompts({ page: "sched" }, busy)[0]).toBe(k("toSchedule"));
    expect(grizzPrompts({ page: "time" }, busy)[0]).toBe(k("onClock"));
    expect(grizzPrompts({ page: "financials" }, busy)).toEqual([k("profitMonth"), k("revenueMonth"), k("owes"), k("toInvoice")]);
  });

  test("a question with nothing behind it comes last, and only to fill the row", () => {
    const out = grizzPrompts({ page: "jobs" }, { ...quiet, toSchedule: 2 });
    expect(out).toEqual([k("toSchedule"), k("today"), k("needsMe"), k("leads")]);
    expect(grizzPrompts({ page: "jobs" }, busy)).not.toContain(k("activeJobs"));
    expect(grizzPrompts({ page: "dash" }, quiet)).not.toContain(k("onClock"));
  });

  test("today in the morning, tomorrow late in the day, never both", () => {
    expect(grizzPrompts({ page: "sched" }, quiet)).toContain(k("today"));
    const late = grizzPrompts({ page: "sched" }, { ...quiet, hour: 18 });
    expect(late).toContain(k("tomorrow"));
    expect(late).not.toContain(k("today"));
  });

  test("an Operations area counts as its own tab", () => {
    expect(grizzPrompts({ page: "ops", opsTab: "payroll" }, quiet)[0]).toBe(k("payrollDue"));
    expect(grizzPrompts({ page: "ops", opsTab: "nope" }, quiet)[0]).toBe(k("business"));
  });

  test("every key has English and Spanish wording", () => {
    const keys = new Set<string>();
    for (const page of PAGES) for (const now of [quiet, busy, { ...busy, hour: 20 }]) grizzPrompts({ page }, now).forEach((x) => keys.add(x));
    (globalThis as { localStorage?: unknown }).localStorage = { setItem() {}, getItem() { return null; } };
    for (const lang of ["en", "es"] as const) {
      setLang(lang);
      for (const key of keys) expect(t(key)).not.toBe(key);
    }
    setLang("en");
  });
});

test("grizzNow counts from what is loaded", () => {
  const n = grizzNow({
    jobs: [
      { status: "lead" }, { status: "lead", archived: true },
      { status: "quoted", quote_sent_at: "2026-12-01T10:00:00Z" }, { status: "quoted" },
      { status: "accepted" }, { status: "active" }, { status: "complete" }, { status: "invoiced" }, { status: "paid" },
    ],
    timeEntries: [{ start_time: "2026-12-02T14:00:00Z", end_time: "" }, { start_time: "2026-12-01T14:00:00Z", end_time: "2026-12-01T20:00:00Z" }, { start_time: null }],
    schedule: [{ sched_date: "2026-12-02" }, { sched_date: "2026-12-03" }],
    today: "2026-12-02", hour: 10,
  });
  expect(n).toEqual({ leads: 1, quotesWaiting: 1, toSchedule: 1, toInvoice: 1, unpaid: 1, onClock: 1, visitsToday: 1, active: 1, hour: 10 });
});
