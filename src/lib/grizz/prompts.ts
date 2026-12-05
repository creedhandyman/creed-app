/**
 * Ask Grizz — the ready-made questions on the chat's empty screen. They follow
 * WHERE the chat was opened (the tab) and WHAT is going on right now (leads
 * waiting, someone on the clock, invoices unpaid…), instead of the same four
 * everywhere.
 *
 * PURE (tested in src/__tests__/grizz-prompts.test.ts). Returns i18n KEYS
 * (`grizzChat.p.*`, en + es); the chat shows `t(key)` and sends that same text.
 *
 * Rules:
 *  - At most MAX. Order = most useful first.
 *  - A question about something that is happening now and belongs on this tab
 *    goes first ("3 leads waiting" on Jobs). A question whose answer would be
 *    "nothing" is left out (no "Who's on the clock?" with nobody clocked in),
 *    unless the tab has too few without it.
 *  - Then the tab's own standing questions, then the general ones as filler.
 *  - Only questions Grizz can really answer or do with its tools.
 *  - "Today's brief" is its own button and is not in this list.
 */

export interface GrizzNow {
  /** New requests not quoted yet. */
  leads: number;
  /** Quotes sent and not approved. */
  quotesWaiting: number;
  /** Approved jobs with no visit yet. */
  toSchedule: number;
  /** Finished jobs not invoiced. */
  toInvoice: number;
  /** Invoices sent and not paid. */
  unpaid: number;
  /** People clocked in right now. */
  onClock: number;
  /** Visits on today's schedule. */
  visitsToday: number;
  /** Jobs being worked. */
  active: number;
  /** Local hour, 0-23. */
  hour: number;
}

export const GRIZZ_PROMPT_MAX = 4;

type Rule = { key: string; when?: (n: GrizzNow) => boolean };
const P = (key: string, when?: (n: GrizzNow) => boolean): Rule => ({ key: `grizzChat.p.${key}`, when });

// One question, one condition for "this is worth asking right now".
const Q = {
  today: P("today", (n) => n.hour < 16),
  tomorrow: P("tomorrow", (n) => n.hour >= 16),
  needsMe: P("needsMe"),
  owes: P("owes", (n) => n.unpaid > 0),
  onClock: P("onClock", (n) => n.onClock > 0),
  leads: P("leads", (n) => n.leads > 0),
  quotesWaiting: P("quotesWaiting", (n) => n.quotesWaiting > 0),
  toSchedule: P("toSchedule", (n) => n.toSchedule > 0),
  toInvoice: P("toInvoice", (n) => n.toInvoice > 0),
  activeJobs: P("activeJobs", (n) => n.active > 0),
  overBudget: P("overBudget", (n) => n.active > 0),
  planWeek: P("planWeek"),
  openSlots: P("openSlots"),
  draftQuote: P("draftQuote"),
  addLead: P("addLead"),
  profitMonth: P("profitMonth"),
  revenueMonth: P("revenueMonth"),
  payrollDue: P("payrollDue"),
  business: P("business"),
  crewToday: P("crewToday", (n) => n.visitsToday > 0),
  recentCustomers: P("recentCustomers"),
};

const GENERAL: Rule[] = [Q.today, Q.tomorrow, Q.needsMe, Q.owes, Q.onClock];

/** Per tab: what is happening now first, then the tab's standing questions. */
const BY_TAB: Record<string, Rule[]> = {
  dash: [Q.today, Q.tomorrow, Q.needsMe, Q.leads, Q.owes, Q.onClock],
  qf: [Q.leads, Q.quotesWaiting, Q.draftQuote, Q.addLead],
  jobs: [Q.leads, Q.toSchedule, Q.toInvoice, Q.owes, Q.overBudget, Q.activeJobs, Q.quotesWaiting],
  sched: [Q.toSchedule, Q.today, Q.tomorrow, Q.planWeek, Q.openSlots],
  time: [Q.onClock, Q.overBudget, Q.today, Q.tomorrow, Q.payrollDue, Q.activeJobs],
  workvision: [Q.onClock, Q.overBudget, Q.today, Q.tomorrow, Q.activeJobs, Q.payrollDue],
  payroll: [Q.payrollDue, Q.onClock, Q.profitMonth],
  financials: [Q.profitMonth, Q.revenueMonth, Q.owes, Q.toInvoice, Q.overBudget, Q.payrollDue],
  customers: [Q.owes, Q.leads, Q.recentCustomers, Q.addLead, Q.quotesWaiting],
  ops: [Q.business, Q.profitMonth, Q.payrollDue, Q.owes, Q.onClock],
  map: [Q.onClock, Q.crewToday, Q.today, Q.tomorrow],
  mileage: [Q.crewToday, Q.today, Q.tomorrow, Q.onClock],
  texts: [Q.leads, Q.quotesWaiting, Q.owes, Q.needsMe],
};

/** The questions to offer, as i18n keys. `opsTab` = the Operations area open
 *  (customers / payroll / financials…), which counts as its own tab. */
export function grizzPrompts(where: { page?: string | null; opsTab?: string | null }, now: GrizzNow): string[] {
  const page = where.page === "ops" && where.opsTab && BY_TAB[where.opsTab] ? where.opsTab : String(where.page || "");
  const own = BY_TAB[page] || [];
  const out: string[] = [];
  const add = (r: Rule) => { if (out.length < GRIZZ_PROMPT_MAX && !out.includes(r.key)) out.push(r.key); };
  const live = (r: Rule) => !r.when || r.when(now);

  for (const r of own) if (live(r)) add(r);
  for (const r of GENERAL) if (live(r)) add(r);
  // Still short (a quiet day): the tab's other questions, then the general ones.
  for (const r of own) if (r !== Q.today && r !== Q.tomorrow) add(r);
  for (const r of GENERAL) if (r !== Q.today && r !== Q.tomorrow) add(r);
  return out;
}

/** The numbers above, from what the phone already has loaded. */
export function grizzNow(input: {
  jobs: { status?: string | null; archived?: boolean | null; quote_sent_at?: string | null }[];
  timeEntries: { start_time?: string | null; end_time?: string | null }[];
  schedule: { sched_date?: string | null }[];
  /** Today as the schedule writes it, YYYY-MM-DD (local). */
  today: string;
  hour: number;
}): GrizzNow {
  const n: GrizzNow = { leads: 0, quotesWaiting: 0, toSchedule: 0, toInvoice: 0, unpaid: 0, onClock: 0, visitsToday: 0, active: 0, hour: input.hour };
  for (const j of input.jobs || []) {
    if (j.archived) continue;
    switch (j.status) {
      case "lead": n.leads++; break;
      case "quoted": if (j.quote_sent_at) n.quotesWaiting++; break;
      case "accepted": n.toSchedule++; break;
      case "active": n.active++; break;
      case "complete": n.toInvoice++; break;
      case "invoiced": n.unpaid++; break;
    }
  }
  n.onClock = (input.timeEntries || []).filter((e) => !!e.start_time && !e.end_time).length;
  n.visitsToday = (input.schedule || []).filter((s) => String(s.sched_date || "").slice(0, 10) === input.today).length;
  return n;
}
