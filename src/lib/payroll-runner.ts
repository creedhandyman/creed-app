/**
 * Shared payroll-run logic — used by both the manual "Run Payroll"
 * button in Payroll.tsx AND the Vercel cron at /api/payroll/auto-run.
 *
 * The pure parts (loading unpaid time_entries, computing hrs/pay,
 * building the stub HTML, writing pay_history + marking paid_at +
 * recording quest_payouts) live here so the cron endpoint doesn't
 * have to duplicate them. Payroll.tsx still owns the UI bits
 * (confirmation modal, toast, quest approval checkboxes).
 *
 * Concurrency: the helper claims unpaid entries atomically by
 * issuing an UPDATE ... WHERE paid_at IS NULL and reading back the
 * rows that were actually claimed. Two parallel invocations cannot
 * both pay the same entry — only one update sees the row in its
 * pre-NULL state. This is what makes the cron endpoint safe against
 * double-fire (Vercel cron retries, manual re-trigger overlapping
 * with the scheduled run, etc.).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { wrapPrint } from "./print-template";
import { isHex } from "./brand";
import { usd } from "@/lib/money";

export type StubJob = { job: string; hrs: number; amount: number };
export type StubBonus = { name: string; amount: number };

export interface StubInput {
  empName: string;
  empNum: string;
  rate: number;
  payDate: string;            // human label, e.g. "Apr 30, 2026"
  stubNum: string;            // PS-XXXXXX
  totalHrs: number;
  laborPay: number;
  totalBonus: number;
  totalPay: number;
  jobs: StubJob[];
  bonuses: StubBonus[];
  org: {
    name?: string; phone?: string; email?: string;
    address?: string; license_num?: string; logo_url?: string;
    brand_color?: string; brand_color_2?: string;
  };
}

/** Pure builder for the pay-stub HTML. Same renderer used at process-pay
 *  time (frozen into pay_history.details.stubHtml) AND when rebuilding
 *  legacy pay_history rows whose details predate the snapshot field. */
export function buildStubHtml(s: StubInput): string {
  const accent = isHex(s.org.brand_color) ? s.org.brand_color : "#2E75B6";
  const esc = (x: string) =>
    String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const jobRows = s.jobs
    .map((j) =>
      `<tr><td>${esc(j.job)}</td><td class="r">${j.hrs.toFixed(2)}</td><td class="r">${usd(j.amount)}</td></tr>`,
    )
    .join("");
  const bonusRows = s.bonuses
    .map((b) =>
      `<tr><td><span style="color:#9d4edd;font-weight:600">★ ${esc(b.name)}</span></td><td class="r dim">Bonus</td><td class="r">${usd(b.amount)}</td></tr>`,
    )
    .join("");

  const body = `
<section style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:20px">
  <div class="box">
    <div class="label">Employee</div>
    <div class="value">${esc(s.empName)}</div>
  </div>
  <div class="box">
    <div class="label">Employee #</div>
    <div class="value">${esc(s.empNum || "—")}</div>
  </div>
  <div class="box">
    <div class="label">Hourly Rate</div>
    <div class="value">${usd(s.rate)}/hr</div>
  </div>
</section>

<h2>Earnings Detail</h2>
<table>
  <thead>
    <tr>
      <th>Job / Item</th>
      <th class="r" style="width:90px">Hours</th>
      <th class="r" style="width:110px">Amount</th>
    </tr>
  </thead>
  <tbody>
    ${jobRows || '<tr><td colspan="3" class="dim">No labor entries</td></tr>'}
    ${bonusRows}
  </tbody>
</table>

<section style="background:linear-gradient(135deg,#f0f4f8 0%,#e8eef5 100%);border-radius:10px;padding:18px 22px;margin:18px 0;border-left:4px solid ${accent}">
  <div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0">
    <span class="muted">Total Hours</span><span style="font-family:Oswald,sans-serif">${s.totalHrs.toFixed(2)}</span>
  </div>
  <div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0">
    <span class="muted">Labor (${s.totalHrs.toFixed(2)} × ${usd(s.rate)}/hr)</span><span style="font-family:Oswald,sans-serif">${usd(s.laborPay)}</span>
  </div>
  ${s.totalBonus > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0;color:#9d4edd"><span>★ Quest Bonuses (${s.bonuses.length})</span><span style="font-family:Oswald,sans-serif">${usd(s.totalBonus)}</span></div>` : ""}
  <div style="display:flex;justify-content:space-between;align-items:center;border-top:2px solid ${accent};margin-top:10px;padding-top:12px">
    <span style="font-family:Oswald,sans-serif;font-size:13px;text-transform:uppercase;letter-spacing:.1em;color:${accent}">Net Pay</span>
    <span style="font-family:Oswald,sans-serif;font-size:28px;font-weight:700;color:${accent}">${usd(s.totalPay)}</span>
  </div>
</section>

<div style="font-size:10.5px;color:#888;margin-top:12px;line-height:1.6">
  <p>This statement reflects gross earnings only. It is not an official tax document. For tax purposes, refer to your W-2 or 1099.</p>
</div>
`;

  return wrapPrint(
    {
      orgName: s.org.name || "Service Provider",
      orgPhone: s.org.phone,
      orgEmail: s.org.email,
      orgAddress: s.org.address,
      orgLicense: s.org.license_num,
      orgLogo: s.org.logo_url,
      accent,
      accent2: s.org.brand_color_2 || undefined,
      docTitle: "Pay Stub",
      docNumber: s.stubNum,
      docDate: s.payDate,
      docSubtitle: s.empName,
    },
    body,
  );
}

export interface ApprovedBonus {
  key: string;
  name: string;
  bonus: number;
}

export interface RunPayrollOpts {
  supabase: SupabaseClient;
  orgId: string;
  userId: string;
  userName: string;
  rate: number;
  empNum?: string;
  /** ISO timestamp to stamp on each paid time_entries row. Defaults
   *  to "now" — passing it explicitly is useful when the cron wants
   *  every per-user run in a batch to share the same paid_at. */
  paidAt?: string;
  /** Bonuses the admin has explicitly approved for this pay cycle.
   *  Auto-run MUST pass [] here — pending quests stay pending until a
   *  human reviews them in the Payroll UI. Only approved bonuses
   *  insert a quest_payouts row and roll into total pay. */
  approvedBonuses?: ApprovedBonus[];
  /** Org branding for the stub HTML. */
  org?: StubInput["org"];
  /** If true, the claim query also captures unpaid entries with
   *  user_id IS NULL whose user_name matches userName. Used by the
   *  manual Payroll.tsx flow to keep legacy entries (pre user_id
   *  column) reachable by their owner. Auto-run leaves this false to
   *  avoid attributing nameless entries to the wrong profile when
   *  two profiles share a display name. */
  includeLegacyNameMatch?: boolean;
}

export interface RunPayrollResult {
  ok: boolean;
  /** True when there were no unpaid entries to process. Not an error —
   *  the cron skips these orgs/users cleanly. */
  skipped?: boolean;
  reason?: string;
  payHistoryId?: string;
  entriesPaid: number;
  totalHrs: number;
  laborPay: number;
  totalBonus: number;
  totalPay: number;
  error?: string;
  /** The run didn't finish and these hours still read as paid (or nobody could
   *  tell), so no later run will ever pay them. Callers must say so (never just
   *  "failed") and can retry with settleStuckPay. */
  stuck?: StuckPay;
  /** Names of bonuses that WERE paid but couldn't be marked as paid: Payroll
   *  will offer them again, so callers must say not to approve them twice. */
  unmarkedBonuses?: string[];
}

/** One person's unfinished pay run: all it takes to look again later. Plain
 *  data, so the scheduled run can hand it to the screen. */
export interface StuckPay {
  orgId: string;
  userId: string;
  userName: string;
  /** Stamped on the hours by this run only: how its hours are told apart from
   *  hours another run has paid since. */
  paidAt: string;
  /** Also claimed old hours that carry only the person's name. */
  byName: boolean;
  /** On the pay record, to recognise it. "" = the run never got that far. */
  stubNum: string;
  payDate: string;
  bonuses: { key: string; name?: string; bonus: number }[];
}

/** Pauses before each try (what went wrong is usually a short outage). */
const SETTLE_WAITS_MS = [400, 1000, 2000];
/** When the ANSWER was lost, the record may still be on its way in. Looking too
 *  soon finds nothing, puts the hours back, and then the record lands: paid
 *  twice. So the first look waits longer. */
const LOST_WAITS_MS = [2500, 1000, 2000];
const pause = (ms: number) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** Which time entries are this person's. */
function whoseHours(run: Pick<StuckPay, "userId" | "userName" | "byName">): string {
  // Commas / parens / quotes inside the name must not break the filter.
  const name = String(run.userName).replace(/"/g, '\\"');
  return run.byName ? `user_id.eq.${run.userId},and(user_id.is.null,user_name.eq."${name}")` : `user_id.eq.${run.userId}`;
}

/** The hours this run marked paid. Throws when it can't look. */
async function hoursOf(supabase: SupabaseClient, run: StuckPay): Promise<TimeEntryRow[]> {
  const { data, error } = await supabase.from("time_entries").select().eq("paid_at", run.paidAt).or(whoseHours(run));
  if (error) throw error;
  return (data as TimeEntryRow[] | null) || [];
}

/** Did the pay record get saved after all? A dropped connection loses the
 *  ANSWER as often as the request, and putting hours back that were paid would
 *  pay them twice. Throws when it can't look. */
async function savedRecord(supabase: SupabaseClient, run: StuckPay): Promise<string | null> {
  if (!run.stubNum) return null;
  const { data, error } = await supabase.from("pay_history").select("id, details")
    .eq("org_id", run.orgId).eq("user_id", run.userId).eq("pay_date", run.payDate);
  if (error) throw error;
  const hit = ((data as { id: string; details: unknown }[] | null) || [])
    .find((r) => (typeof r.details === "string" ? r.details : JSON.stringify(r.details ?? "")).includes(run.stubNum));
  return hit?.id ?? null;
}

/** Mark the paid bonuses as paid. Returns the names of any it couldn't mark. */
async function recordBonuses(supabase: SupabaseClient, run: StuckPay): Promise<string[]> {
  const unmarked: string[] = [];
  for (const q of run.bonuses) {
    const row = { org_id: run.orgId, user_id: run.userId, quest_key: q.key, bonus_amount: q.bonus, paid_date: run.payDate };
    let done = false;
    for (const ms of [0, 500, 1500]) {
      await pause(ms);
      try {
        // An earlier try may have been saved with only its answer lost.
        if (ms) {
          const { data, error } = await supabase.from("quest_payouts").select("quest_key")
            .eq("user_id", run.userId).eq("quest_key", q.key).eq("paid_date", run.payDate);
          if (error) continue;
          if ((data as unknown[] | null)?.length) { done = true; break; }
        }
        const { error } = await supabase.from("quest_payouts").insert(row);
        if (!error) { done = true; break; }
      } catch { /* try again */ }
    }
    if (!done) unmarked.push(q.name || q.key);
  }
  return unmarked;
}

export type Settled =
  /** The pay record is there: the person WAS paid, the hours stay paid. */
  | { state: "paid"; payHistoryId: string; unmarkedBonuses?: string[] }
  /** No record, and the hours are back to unpaid. */
  | { state: "released" }
  /** Couldn't finish; `hrs` still marked paid (null = couldn't look). */
  | { state: "stuck"; hrs: number | null };

/**
 * Finish a pay run whose pay record "didn't save": if it did save after all,
 * keep the hours paid; otherwise put them back to unpaid. Hours are only put
 * back once the server has said there is no record. Tries a few times and
 * checks what the server really holds. Never throws.
 */
export async function settleStuckPay(supabase: SupabaseClient, run: StuckPay, waits: readonly number[] = SETTLE_WAITS_MS): Promise<Settled> {
  let hrs: number | null = null;
  for (const ms of waits) {
    await pause(ms);
    try {
      const id = await savedRecord(supabase, run);
      if (id) {
        const unmarked = await recordBonuses(supabase, run);
        return { state: "paid", payHistoryId: id, ...(unmarked.length ? { unmarkedBonuses: unmarked } : {}) };
      }
      const { error } = await supabase.from("time_entries").update({ paid_at: null }).eq("paid_at", run.paidAt).or(whoseHours(run));
      // Look either way: no error isn't proof (a write the database's rules
      // filter out changes nothing and says nothing).
      const left = await hoursOf(supabase, run);
      if (!error && !left.length) return { state: "released" };
      hrs = left.reduce((h, e) => h + (Number(e.hours) || 0), 0);
    } catch { /* try again */ }
  }
  return { state: "stuck", hrs };
}

interface TimeEntryRow {
  id: string;
  job?: string | null;
  hours?: number | null;
  user_id?: string | null;
  user_name?: string | null;
  org_id?: string | null;
  paid_at?: string | null;
}

interface PayHistoryRow {
  id: string;
}

/**
 * Claim every unpaid time_entries row for this user and turn them
 * into a single pay_history row. Returns a summary. Never throws —
 * errors surface via the `error` field on the result.
 */
export async function runPayrollForUser(opts: RunPayrollOpts): Promise<RunPayrollResult> {
  const {
    supabase,
    orgId,
    userId,
    userName,
    rate,
    empNum,
    paidAt: paidAtIn,
    approvedBonuses,
    org,
    includeLegacyNameMatch,
  } = opts;

  const paidAt = paidAtIn || new Date().toISOString();
  const bonuses = approvedBonuses || [];

  // 1. Atomic claim. UPDATE ... RETURNING gives us the rows that were
  // unpaid *at the instant we wrote* — a second concurrent run will
  // get back an empty array since paid_at is no longer NULL.
  //
  // org_id scoping: the cron path runs with the service role key (RLS
  // bypassed) and MUST filter by org_id to avoid touching other orgs.
  // The manual path runs with the anon key and relies on RLS to scope
  // — so we skip the explicit filter there to keep legacy rows with
  // NULL org_id reachable (Payroll.tsx pre-refactor never filtered).
  //
  // Never claim a shift that's still running (start_time set, no end_time).
  // It has 0 hours now; claiming it stamps paid_at, and the hours patched on
  // at clock-out would then be invisible to every later run — lost pay. It
  // rolls into the next payroll once closed. Manual entries have no
  // start_time, so they always qualify.
  const CLOSED_ARMS = "end_time.not.is.null,start_time.is.null";
  const CLOSED = `or(${CLOSED_ARMS})`;
  let claimQuery = supabase
    .from("time_entries")
    .update({ paid_at: paidAt })
    .is("paid_at", null);

  if (!includeLegacyNameMatch) {
    claimQuery = claimQuery.eq("org_id", orgId);
  }

  if (includeLegacyNameMatch) {
    // PostgREST OR syntax — either user_id matches, OR user_id is null
    // AND user_name matches (the legacy fallback). Escape user_name so
    // commas / parens / quotes inside the name don't break the filter.
    const escapedName = String(userName).replace(/"/g, '\\"');
    // One `or` param only — the closed-shift test is nested into each arm.
    claimQuery = claimQuery.or(
      `and(user_id.eq.${userId},${CLOSED}),and(user_id.is.null,user_name.eq."${escapedName}",${CLOSED})`,
    );
  } else {
    claimQuery = claimQuery.eq("user_id", userId).or(CLOSED_ARMS);
  }

  const now = new Date();
  const run: StuckPay = {
    orgId, userId, userName, paidAt, byName: !!includeLegacyNameMatch, stubNum: "",
    payDate: now.toLocaleDateString("en-US"), bonuses: bonuses.map((b) => ({ key: b.key, name: b.name, bonus: b.bonus })),
  };
  const nothing = { entriesPaid: 0, totalHrs: 0, laborPay: 0, totalBonus: 0, totalPay: 0 };

  const { data: claimed, error: claimErr } = await claimQuery.select();
  let entries = (claimed as TimeEntryRow[] | null) || [];

  if (claimErr) {
    // The hours may be marked paid all the same (the answer got lost). Look,
    // and carry on with them if so.
    let looked = false;
    for (const ms of [400, 1500]) {
      await pause(ms);
      try { entries = await hoursOf(supabase, run); looked = true; if (entries.length) break; } catch { /* again */ }
    }
    if (!entries.length) {
      return {
        ok: false, ...nothing,
        ...(looked ? {} : { stuck: run }),
        error: looked ? claimErr.message : `Lost the connection while paying ${userName}. They were NOT paid, but their hours may be marked paid (${claimErr.message}).`,
      };
    }
  }

  if (entries.length === 0) {
    return { ok: true, skipped: true, reason: "no unpaid entries", ...nothing };
  }

  const totalHrs = entries.reduce((s, e) => s + (Number(e.hours) || 0), 0);
  const laborPay = totalHrs * rate;
  const totalBonus = bonuses.reduce((s, b) => s + (b.bonus || 0), 0);
  const totalPay = laborPay + totalBonus;

  const byJob: Record<string, number> = {};
  for (const e of entries) {
    const k = (e.job as string) || "General";
    byJob[k] = (byJob[k] || 0) + (Number(e.hours) || 0);
  }
  const jobs: StubJob[] = Object.entries(byJob).map(([job, hrs]) => ({
    job,
    hrs,
    amount: parseFloat((hrs * rate).toFixed(2)),
  }));

  const payDateLabel = now.toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric",
  });
  const stubNum = "PS-" + Date.now().toString(36).toUpperCase().slice(-6);
  run.stubNum = stubNum;

  const stubInput: StubInput = {
    empName: userName,
    empNum: empNum || "",
    rate,
    payDate: payDateLabel,
    stubNum,
    totalHrs,
    laborPay,
    totalBonus,
    totalPay,
    jobs,
    bonuses: bonuses.map((b) => ({ name: b.name, amount: b.bonus })),
    org: org || {},
  };
  const stubHtml = buildStubHtml(stubInput);

  // 2. Insert the pay_history row. If this fails, the claim above has already
  // stamped paid_at: settleStuckPay checks the record really isn't there, then
  // puts the hours back so they re-appear in the next pay cycle.
  const record = {
    org_id: orgId,
    user_id: userId,
    name: userName,
    pay_date: run.payDate,
    hours: totalHrs,
    amount: totalPay,
    entries: entries.length,
    details: JSON.stringify({
      jobs,
      bonuses: bonuses.map((b) => ({ name: b.name, amount: b.bonus })),
      rate,
      stubNum,
      stubHtml,
    }),
  };
  const save = (row: typeof record & { id?: string }) => supabase.from("pay_history").insert(row).select().single();
  // The record brings its own id: a browser resends a request whose connection
  // was cut, and without an id the second copy became a second pay record.
  const id = globalThis.crypto?.randomUUID?.();
  let { data: phInserted, error: phErr } = await save(id ? { id, ...record } : record);
  // A coded refusal means nothing was saved, so it's safe to go again letting
  // the database pick the id. (23505 = our own first copy is already in.)
  if (id && phErr?.code && phErr.code !== "23505") ({ data: phInserted, error: phErr } = await save(record));

  let payHistoryId = (phInserted as PayHistoryRow | null)?.id;
  let unmarked: string[] | undefined;
  if (phErr) {
    // A real refusal from the database has a code; a lost answer doesn't.
    const end = await settleStuckPay(supabase, run, phErr.code ? SETTLE_WAITS_MS : LOST_WAITS_MS);
    if (end.state !== "paid") {
      const stuck = end.state === "stuck";
      // eslint-disable-next-line no-console
      if (stuck) console.error("[payroll] unfinished pay run:", run);
      return {
        ok: false, entriesPaid: 0, totalHrs, laborPay, totalBonus, totalPay,
        ...(stuck ? { stuck: run } : {}),
        error: end.state === "released"
          ? `The pay record didn't save (${phErr.message}). ${userName}'s hours are back to unpaid.`
          : end.hrs === null
            ? `Lost the connection before ${userName}'s pay was confirmed. ${totalHrs.toFixed(2)} hrs are marked paid, but there may be no pay record. Look for one in Payment History before paying them.`
            : `${userName} was NOT paid, but ${end.hrs.toFixed(2)} hrs are still marked paid, so the next payroll will skip them. The pay record didn't save (${phErr.message}).`,
      };
    }
    payHistoryId = end.payHistoryId; // it was saved; only the answer got lost
    unmarked = end.unmarkedBonuses;
  } else {
    // 3. Record quest payouts for the approved bonuses (none on the auto run).
    unmarked = await recordBonuses(supabase, run);
  }

  return {
    ok: true,
    ...(unmarked?.length ? { unmarkedBonuses: unmarked } : {}),
    payHistoryId,
    entriesPaid: entries.length,
    totalHrs,
    laborPay,
    totalBonus,
    totalPay,
  };
}
