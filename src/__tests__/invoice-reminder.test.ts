import { balanceDue, invoiceChannel, invoiceReminderDue } from "../lib/invoice-reminder";
import { ymdInZone } from "../lib/dates";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-02T20:00:00Z");
const job = (over: Record<string, unknown> = {}) => ({
  status: "invoiced",
  archived: false,
  total: 300,
  amount_paid: 0,
  invoice_sent_at: new Date(T0).toISOString(),
  invoice_reminder_count: 0,
  ...over,
});

describe("balanceDue", () => {
  it("is total minus paid, never negative", () => {
    expect(balanceDue({ total: 300, amount_paid: 125.5 })).toBe(174.5);
    expect(balanceDue({ total: "300", amount_paid: "300" })).toBe(0);
    expect(balanceDue({ total: 100, amount_paid: 150 })).toBe(0);
    expect(balanceDue({ total: null, amount_paid: null })).toBe(0);
  });
});

describe("invoiceReminderDue", () => {
  it("fires at 3, 7 and 14 days, then stops", () => {
    expect(invoiceReminderDue(job(), T0 + 2 * DAY)).toBeNull();
    expect(invoiceReminderDue(job(), T0 + 3 * DAY)).toBe(1);
    expect(invoiceReminderDue(job({ invoice_reminder_count: 1 }), T0 + 5 * DAY)).toBeNull();
    expect(invoiceReminderDue(job({ invoice_reminder_count: 1 }), T0 + 7 * DAY)).toBe(2);
    expect(invoiceReminderDue(job({ invoice_reminder_count: 2 }), T0 + 14 * DAY)).toBe(3);
    expect(invoiceReminderDue(job({ invoice_reminder_count: 3 }), T0 + 60 * DAY)).toBeNull();
  });

  it("lets a once-a-day cron catch an afternoon invoice on day 3", () => {
    expect(invoiceReminderDue(job(), T0 + 3 * DAY - 4 * HOUR)).toBe(1);
  });

  it("stops when paid, archived, not invoiced, or never sent", () => {
    expect(invoiceReminderDue(job({ amount_paid: 300 }), T0 + 10 * DAY)).toBeNull();
    expect(invoiceReminderDue(job({ archived: true }), T0 + 10 * DAY)).toBeNull();
    expect(invoiceReminderDue(job({ status: "paid" }), T0 + 10 * DAY)).toBeNull();
    expect(invoiceReminderDue(job({ invoice_sent_at: null }), T0 + 10 * DAY)).toBeNull();
  });

  it("still reminds about a partly paid invoice", () => {
    expect(invoiceReminderDue(job({ amount_paid: 150 }), T0 + 3 * DAY)).toBe(1);
  });
});

describe("invoiceChannel", () => {
  it("emails property managers, never texts them", () => {
    expect(invoiceChannel({ propertyManager: true, consent: true, phone: "3165550100", email: "pm@example.com" })).toBe("email");
    expect(invoiceChannel({ propertyManager: true, consent: true, phone: "3165550100" })).toBe("owner");
  });

  it("texts a customer only with their opt-in", () => {
    expect(invoiceChannel({ propertyManager: false, consent: true, phone: "3165550100", email: "a@b.co" })).toBe("sms");
    expect(invoiceChannel({ propertyManager: false, consent: false, phone: "3165550100", email: "a@b.co" })).toBe("email");
    expect(invoiceChannel({ propertyManager: false, consent: false, phone: "3165550100" })).toBe("owner");
  });
});

describe("ymdInZone", () => {
  it("uses Central time, not UTC", () => {
    // 11 PM UTC on Nov 9 is 5 PM Central on Nov 9.
    const t = Date.parse("2026-11-09T23:00:00Z");
    expect(ymdInZone(t)).toBe("2026-11-09");
    expect(ymdInZone(t, 1)).toBe("2026-11-10");
    // 2 AM UTC on Nov 10 is still Nov 9 in Wichita.
    expect(ymdInZone(Date.parse("2026-11-10T02:00:00Z"))).toBe("2026-11-09");
  });

  it("rolls over month ends", () => {
    expect(ymdInZone(Date.parse("2026-11-30T20:00:00Z"), 1)).toBe("2026-12-01");
  });
});

describe("bank transfer clearing (2.0 sweep)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require("@/lib/invoice-reminder") as typeof import("@/lib/invoice-reminder");
  const now = Date.parse("2026-12-05T12:00:00Z");
  const job = { status: "invoiced", total: 500, amount_paid: 0, invoice_sent_at: "2026-11-20T12:00:00Z", invoice_reminder_count: 0 };
  it("no reminder while a bank payment clears", () => {
    expect(m.invoiceReminderDue(job, now)).toBe(1);
    expect(m.invoiceReminderDue({ ...job, bankPendingAt: "2026-12-03T12:00:00Z" }, now)).toBeNull();
  });
  it("a stale marker (lost webhook) stops holding after 10 days", () => {
    expect(m.invoiceReminderDue({ ...job, bankPendingAt: "2026-11-24T12:00:00Z" }, now)).toBe(1);
  });
  it("reads the marker off the job blob", () => {
    expect(m.readBankPending(JSON.stringify({ bankPaymentPending: { at: "2026-12-03T12:00:00Z", amount: 500 } }), now)).toBe("2026-12-03T12:00:00Z");
    expect(m.readBankPending(JSON.stringify({ rooms: [] }), now)).toBeNull();
  });
});

describe("two bank transfers on one job (job 03a794b5, 2026-12-11)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require("@/lib/invoice-reminder") as typeof import("@/lib/invoice-reminder");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { balanceOf } = require("@/lib/job-send") as typeof import("@/lib/job-send");
  const now = Date.parse("2026-12-11T16:00:00Z");

  it("the first one clearing leaves the second one on its way", () => {
    const blob: Record<string, unknown> = {};
    // Deposit by bank Dec 2, balance by bank Dec 8 (before the deposit cleared).
    m.applyBankPending(blob, "cs_deposit", "2026-12-02T19:57:00Z", 503.2);
    m.applyBankPending(blob, "cs_balance", "2026-12-08T02:58:00Z", 503.2);
    expect(m.bankClearing(JSON.stringify(blob), Date.parse("2026-12-08T03:00:00Z"))).toBe(1006.4);
    // Dec 8 13:14 the deposit cleared (recorded as paid, its marker goes).
    expect(m.applyBankPending(blob, "cs_deposit", null)).toBe(true);
    const rooms = JSON.stringify(blob);
    expect(m.bankClearing(rooms, now)).toBe(503.2);
    expect(m.readBankPending(rooms, now)).toBe("2026-12-08T02:58:00Z");
    const job = { status: "invoiced", total: 1006.4, amount_paid: 503.2, invoice_sent_at: "2026-12-07T23:07:00Z", invoice_reminder_count: 0, rooms };
    // No "you still owe $503.20" reminder (the old single marker sent one Dec 11).
    expect(m.invoiceReminderDue({ ...job, bankPendingAt: m.readBankPending(rooms, now) }, now)).toBeNull();
    // Shown as on its way, nothing left to ask for.
    expect(balanceOf(job, now)).toEqual({ paid: 503.2, clearing: 503.2, due: 0 });
    // Then the balance clears too: nothing pending any more.
    m.applyBankPending(blob, "cs_balance", null);
    expect(blob.bankPaymentsPending).toBeUndefined();
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(0);
  });

  it("a failed transfer removes only its own entry", () => {
    const blob: Record<string, unknown> = {};
    m.applyBankPending(blob, "cs_a", "2026-12-08T00:00:00Z", 100);
    m.applyBankPending(blob, "cs_b", "2026-12-09T00:00:00Z", 50);
    m.applyBankPending(blob, "cs_a", null);
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(50);
  });

  it("a marker written before this change (single slot) still counts, and an unknown session clearing removes it", () => {
    const blob: Record<string, unknown> = { bankPaymentPending: { at: "2026-12-08T00:00:00Z", amount: 503.2 } };
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(503.2);
    m.applyBankPending(blob, "cs_new", "2026-12-09T00:00:00Z", 10);
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(513.2);
    expect(m.applyBankPending(blob, "cs_new", null)).toBe(true); // its own entry only
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(503.2);
    expect(m.applyBankPending(blob, "cs_old_unrecorded", null)).toBe(true);
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(0);
    expect(m.applyBankPending(blob, "cs_other", null)).toBe(false); // nothing left: nothing written
  });

  it("a transfer older than the 10-day hold stops counting", () => {
    const blob: Record<string, unknown> = {};
    m.applyBankPending(blob, "cs_old", "2026-11-28T00:00:00Z", 200);
    m.applyBankPending(blob, "cs_new", "2026-12-10T00:00:00Z", 30);
    expect(m.bankClearing(JSON.stringify(blob), now)).toBe(30);
  });
});
