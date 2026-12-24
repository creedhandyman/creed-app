"use client";
import { useState, useRef, useEffect } from "react";
import { useStore } from "@/lib/store";
import { db, supabase } from "@/lib/supabase";
import { t, getLang } from "@/lib/i18n";
import { formatHours } from "@/lib/dates";
import { Icon } from "../Icon";
import TopBar from "@/components/TopBar";
import { openPrint } from "@/lib/print-template";
import { buildStubHtml, runPayrollForUser, settleStuckPay, type StubInput, type StuckPay } from "@/lib/payroll-runner";
import { computeQuests, parseQuestConfig } from "@/lib/quests";
import { isStaleOpenEntry } from "@/lib/shift";
import { payRate, isUsersEntry } from "@/lib/pay";
import type { PayHistory } from "@/lib/types";

/** Trigger a browser download of an HTML string as a .html file. Used by
 *  the per-entry Download button so the employee can save the stub
 *  locally and open / print / save-as-PDF on their own time. */
function downloadHtmlFile(html: string, filename: string) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const STUB_PAY_METHODS = ["cash", "check", "deposit", "app"] as const;

/** Pay runs that didn't finish (payroll-runner `stuck`): stay on screen,
 *  offering a retry, until each is settled or the person chooses to leave it. */
async function finishRuns(runs: { run: StuckPay; error: string }[]): Promise<void> {
  const st = useStore.getState();
  let left = runs;
  while (left.length) {
    const again = await st.showConfirm(t("payroll.stuckTitle"), `${left.map((x) => x.error).join(" ")} ${t("payroll.stuckRetry")}`, { confirmLabel: t("payroll.tryAgain"), danger: true });
    if (!again) return;
    const ends = await Promise.all(left.map((x) => settleStuckPay(supabase, x.run)));
    const names = (state: string) => left.filter((_, i) => ends[i].state === state).map((x) => x.run.userName).join(", ");
    const said = [
      names("paid") && t("payroll.stuckPaid").replace("{who}", names("paid")),
      names("released") && t("payroll.stuckFixed").replace("{who}", names("released")),
      names("stuck") && t("payroll.stuckLeft"),
    ].filter(Boolean).join(" ");
    st.showToast(said, names("stuck") ? "error" : "success");
    for (const [i, e] of ends.entries()) if (e.state === "paid") await warnUnmarked(left[i].run.userName, e.unmarkedBonuses);
    left = left.filter((_, i) => ends[i].state === "stuck");
  }
}

/** A bonus that was paid but couldn't be marked so is offered again: say so in
 *  a box that stays until it's read. */
async function warnUnmarked(who: string, names: string[] | undefined): Promise<void> {
  if (!names?.length) return;
  await useStore.getState().showConfirm(t("payroll.unmarkedTitle"), t("payroll.unmarkedBody").replace("{quest}", names.join(", ")).replace("{who}", who), { confirmLabel: t("payroll.gotIt") });
}

type PayRunError = { userName: string; error: string; stuck?: StuckPay };
/** Name everyone a pay run failed for ("Process all" left them out, so a
 *  failed person looked paid), then offer to put any stuck hours back. */
const notPaidNote = (errors: PayRunError[] | undefined): string[] =>
  errors?.length ? [t("payroll.notPaid").replace("{who}", errors.map((e) => e.userName).join(", "))] : [];
async function fixStuck(errors: PayRunError[] | undefined): Promise<void> {
  await finishRuns((errors || []).flatMap((e) => (e.stuck ? [{ run: e.stuck, error: e.error }] : [])));
}

export default function Payroll({ embedded }: { embedded?: boolean }) {
  const user = useStore((s) => s.user)!;
  const org = useStore((s) => s.org);
  const profiles = useStore((s) => s.profiles);
  const jobs = useStore((s) => s.jobs);
  const reviews = useStore((s) => s.reviews);
  const referrals = useStore((s) => s.referrals);
  const timeEntries = useStore((s) => s.timeEntries);
  const payHistory = useStore((s) => s.payHistory);
  const questPayouts = useStore((s) => s.questPayouts);
  const loadAll = useStore((s) => s.loadAll);
  const darkMode = useStore((s) => s.darkMode);
  // "Everyone's paid up" only once every table has loaded — an empty store
  // (first launch, offline with no snapshot) must not read as "nothing owed".
  const loading = useStore((s) => s.loading);
  const fullSyncAt = useStore((s) => s.fullSyncAt);
  const dataReady = !loading && fullSyncAt !== null;
  // Inline dark tokens are fixed values — they don't flip for light mode.
  // These surface helpers keep rows/avatars readable (no black-on-black)
  // when the theme is light.
  const surf = darkMode ? "var(--color-card-dark-3)" : "var(--color-card-light)";
  const surfBorder = darkMode ? "var(--color-border-dark-2)" : "var(--color-border-light)";
  const avatarBg = darkMode ? "var(--color-card-dark-2)" : "var(--color-border-light-2)";
  const avatarFg = darkMode ? "#cdd6e6" : "#5a6175";

  const isOwner = user.role === "owner" || user.role === "manager";
  const [sel, setSel] = useState(user.id);
  const selUser = profiles.find((u) => u.id === sel) || user;

  // Only UNPAID entries roll into the next payroll run. Paid entries
  // stay in the table forever so Team Stats can compute lifetime hours
  // and earnings — see TeamStats.tsx careerStats().
  const entries = timeEntries.filter(
    (e) =>
      !e.paid_at &&
      (e.user_id === sel || (sel === user.id && !e.user_id && e.user_name === user.name))
  );
  const totalHrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
  // The person's REAL rate — no guessed rate for pay (rate <= 0 = $0 + "No rate").
  const selRate = payRate(selUser);
  const laborPay = totalHrs * selRate;

  // Group by job
  const byJob: Record<string, number> = {};
  entries.forEach((e) => {
    byJob[e.job || "General"] = (byJob[e.job || "General"] || 0) + (e.hours || 0);
  });

  // Quest bonus detection — find completed quests not yet paid
  // 6-month quest cycle — only count payouts from current cycle
  const now = new Date();
  const cycleStart = new Date(now.getFullYear(), now.getMonth() < 6 ? 0 : 6, 1);
  const paidQuests = questPayouts
    .filter((qp) => {
      if (qp.user_id !== sel) return false;
      try { return new Date(qp.created_at || qp.paid_date) >= cycleStart; } catch { return false; }
    })
    .map((qp) => qp.quest_key);

  // Get quest config bonuses from org
  const { config: questConfig, custom: customQuests } = parseQuestConfig(org?.quest_config);

  // All completed-but-unpaid quests for the selected employee, computed with
  // the SAME per-tech, per-cycle engine the tech sees on their Quests screen —
  // so payroll covers all 12 quests and the amounts always agree (it used to
  // only know 6, measured org-wide/all-time).
  const earnedQuests = computeQuests({
    userId: sel,
    userName: selUser.name || "",
    jobs, reviews, referrals, timeEntries,
    questConfig,
    cycleStart,
    customQuests,
  }).allQuests
    .filter((q) => q.progress >= q.goal && !paidQuests.includes(q.key))
    .map((q) => ({ key: q.key, name: q.name, bonus: q.bonusAmount }));

  // Admins must explicitly approve each earned bonus before it's added to pay.
  // Quests start as "pending" and aren't paid until checked.
  const [approvedBonusKeys, setApprovedBonusKeys] = useState<Set<string>>(() => new Set());
  // Reset approvals when admin switches to a different employee — bonuses are per-person
  useEffect(() => { setApprovedBonusKeys(new Set()); }, [sel]);
  const approvedQuests = earnedQuests.filter((q) => approvedBonusKeys.has(q.key));
  const totalBonus = approvedQuests.reduce((s, q) => s + q.bonus, 0);

  // Dismiss a bonus that triggered by accident: a $0 quest_payouts row marks
  // it handled for this cycle (see isDismissedPayout), so it leaves this list
  // and never pays. No delete policy on quest_payouts, so it's final.
  const dismissing = useRef(false);
  const dismissBonus = async (q: { key: string; name: string; bonus: number }) => {
    if (dismissing.current) return;
    const ok = await useStore.getState().showConfirm(
      t("payroll.dismissBonusTitle"),
      t("payroll.dismissBonusBody").replace("{name}", selUser.name || "").replace("{amount}", String(q.bonus)).replace("{quest}", q.name),
      { confirmLabel: t("payroll.dismissBonus"), danger: true },
    );
    if (!ok) return;
    dismissing.current = true;
    try {
      const row = await db.post("quest_payouts", {
        org_id: org?.id, user_id: sel, quest_key: q.key, bonus_amount: 0,
        paid_date: new Date().toLocaleDateString("en-US"),
      });
      if (!row) return; // db.post already toasted the error
      setApprovedBonusKeys((prev) => { const next = new Set(prev); next.delete(q.key); return next; });
      useStore.getState().showToast(t("payroll.bonusDismissed"), "success");
      await loadAll();
    } finally {
      dismissing.current = false;
    }
  };
  const totalPay = laborPay + totalBonus;

  const [processing, setProcessing] = useState(false);
  const [processingAll, setProcessingAll] = useState(false);
  const [openPay, setOpenPay] = useState<string | number | null>(null);
  const processGuard = useRef(false);

  // ── Stub paid-out status ──
  // Processing pay writes the stub; "Mark paid" records that the money
  // actually went out (pay_history.paid_at / paid_method, owner/manager only).
  const [markStub, setMarkStub] = useState<PayHistory | null>(null);
  const setStubPaid = async (p: PayHistory, method: string | null) => {
    const patch = method ? { paid_at: new Date().toISOString(), paid_method: method } : { paid_at: null, paid_method: null };
    const prev = useStore.getState().payHistory;
    useStore.setState({ payHistory: prev.map((h) => (h.id === p.id ? { ...h, ...patch } : h)) });
    const ok = await db.patch("pay_history", String(p.id), patch);
    if (ok === false) useStore.setState({ payHistory: prev });
    else if (method) useStore.getState().showToast(`${p.name || "Stub"} marked paid · $${(p.amount || 0).toFixed(2)}`, "success");
  };
  const unpaidRecentStubs = (userId: string) => {
    const cutoff = Date.now() - 30 * 86400000;
    return payHistory.filter((h) => h.user_id === userId && !h.paid_at
      && (h.created_at ? Date.parse(h.created_at) >= cutoff : false));
  };

  // Build the StubInput for the *current* unpaid cycle. Used both to save
  // the stub HTML at process-pay time and to populate the pre-pay
  // notification email.
  const buildCurrentStubInput = (): StubInput => ({
    empName: selUser.name,
    empNum: selUser.emp_num || "",
    rate: selRate,
    payDate: new Date().toLocaleDateString("en-US", {
      year: "numeric", month: "long", day: "numeric",
    }),
    stubNum: "PS-" + Date.now().toString(36).toUpperCase().slice(-6),
    totalHrs,
    laborPay,
    totalBonus,
    totalPay,
    jobs: Object.entries(byJob).map(([job, hrs]) => ({
      job,
      hrs,
      amount: parseFloat((hrs * selRate).toFixed(2)),
    })),
    bonuses: approvedQuests.map((q) => ({ name: q.name, amount: q.bonus })),
    org: org || {},
  });

  const processPay = async () => {
    if (!entries.length) return;
    if (!org?.id) return;
    // Never fabricate a rate for a rate-0 crew member — paying them at a made-up
    // $55/hr overpays (the auto-run cron correctly refuses to). Require a real
    // rate, set in Team, before processing pay.
    if (!(selRate > 0)) {
      useStore.getState().showToast(`Set a pay rate for ${selUser.name} in Team before processing pay.`, "warning");
      return;
    }

    // Double-submit guard — lock BEFORE the await so rapid double-clicks don't both pass
    if (processGuard.current) return;
    processGuard.current = true;

    try {
      // Confirmation step
      const confirmed = await useStore.getState().showConfirm(
        "Process Payment",
        `${selUser.name} — ${totalHrs.toFixed(1)} hrs × $${selRate}/hr = $${totalPay.toFixed(2)}${approvedQuests.length ? ` (includes $${totalBonus} approved bonus)` : ""}. Save pay stub?`
      );
      if (!confirmed) return;

      setProcessing(true);

      // Shared runner handles: atomic claim of unpaid time_entries,
      // pay_history row insert (with frozen stub HTML snapshot in
      // details), and quest_payouts inserts for approved bonuses.
      // The cron at /api/payroll/auto-run calls the same helper —
      // see src/lib/payroll-runner.ts.
      const result = await runPayrollForUser({
        supabase,
        orgId: org.id,
        userId: sel,
        userName: selUser.name,
        rate: selUser.rate,
        empNum: selUser.emp_num,
        approvedBonuses: approvedQuests,
        org: org || {},
        // Manual flow preserves the legacy fallback so an owner viewing
        // their own pay still sees pre-user_id rows roll into the run.
        includeLegacyNameMatch: sel === user.id,
      });

      if (!result.ok) {
        if (result.stuck) {
          await finishRuns([{ run: result.stuck, error: result.error || "" }]);
          await loadAll();
          return;
        }
        useStore.getState().showToast(
          `Pay processing failed: ${result.error || "unknown error"}`,
          "error",
        );
        return;
      }
      if (result.skipped) {
        useStore.getState().showToast("No unpaid entries to process", "info");
        return;
      }

      setApprovedBonusKeys(new Set());
      // No auto-print, no auto-email — the saved row is now actionable from
      // the Payment History list (Print / Download / Email buttons per row).
      // Bernard hit cases where the auto-fire mailto stomped on his
      // workflow and the stub print only happened once.
      useStore.getState().showToast(
        `Pay processed: ${selUser.name} — $${result.totalPay.toFixed(2)}. Use Payment History to print / download / email.`,
        "success",
      );
      await warnUnmarked(selUser.name, result.unmarkedBonuses);
      await loadAll();
    } finally {
      setProcessing(false);
      // Allow another submission after 3 seconds
      setTimeout(() => { processGuard.current = false; }, 3000);
    }
  };

  /** Fire a pre-pay notification email (mailto draft) so the employee
   *  knows what's coming on the next payday — no pay_history record
   *  created. Useful as a check-in before actually processing. */
  const notifyUpcomingPay = () => {
    if (!entries.length) return;
    const empEmail = selUser.email;
    if (!empEmail) {
      useStore.getState().showToast("No email on file for this employee", "warning");
      return;
    }
    const stub = buildCurrentStubInput();
    const subject = encodeURIComponent(`Upcoming pay — ${stub.payDate}`);
    const lines = [
      `Hi ${stub.empName},`,
      ``,
      `Here's a preview of your upcoming pay:`,
      ``,
      `Hours: ${stub.totalHrs.toFixed(1)}`,
      `Rate: $${stub.rate}/hr`,
      `Labor: $${stub.laborPay.toFixed(2)}`,
      ...(stub.totalBonus > 0 ? [`Bonuses: $${stub.totalBonus.toFixed(2)}`] : []),
      `Total: $${stub.totalPay.toFixed(2)}`,
      ``,
      `Job breakdown:`,
      ...stub.jobs.map((j) => `  ${j.job}: ${j.hrs.toFixed(1)}h → $${j.amount.toFixed(2)}`),
      ``,
      `This is a preview only — your final pay stub will be available in the app once processed.`,
      ``,
      `Thank you,`,
      `${useStore.getState().org?.name || "Management"}`,
    ].join("\n");
    window.open(`mailto:${empEmail}?subject=${subject}&body=${encodeURIComponent(lines)}`, "_self");
  };

  const userPayHistory = payHistory.filter((p) => p.user_id === sel);

  // Per-employee unpaid pay — drives the team summary bar, the employee
  // rows, and the Process-All total. `amount` uses each person's real rate
  // (no fallback) so it matches what Process All actually pays via the
  // auto-run endpoint; people without a rate show "No rate" and are left out
  // of the total. Includes legacy name-matched entries (null user_id).
  const empRows = profiles
    .map((p) => {
      const unpaid = timeEntries.filter((e) => !e.paid_at && isUsersEntry(e, p));
      const hrs = unpaid.reduce((s, e) => s + (e.hours || 0), 0);
      const rate = payRate(p);
      return {
        id: p.id,
        name: p.name,
        rate,
        hrs,
        amount: hrs * rate,
        hasRate: rate > 0,
        initials: (p.name || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase(),
      };
    })
    .filter((r) => r.hrs > 0)
    .sort((a, b) => b.amount - a.amount);
  const teamUnpaidHours = empRows.reduce((s, r) => s + r.hrs, 0);
  const processAllTotal = empRows.filter((r) => r.hasRate).reduce((s, r) => s + r.amount, 0);
  const teamCycleTotal = processAllTotal;
  // Earned-but-unreviewed quest bonuses per person — the same per-cycle
  // engine + "not already paid this cycle" filter as the selected person's
  // approval list below, so the chip and the list always agree.
  const bonusToReview = (uid: string, name: string): number => {
    const paidKeys = questPayouts
      .filter((qp) => {
        if (qp.user_id !== uid) return false;
        try { return new Date(qp.created_at || qp.paid_date) >= cycleStart; } catch { return false; }
      })
      .map((qp) => qp.quest_key);
    return computeQuests({
      userId: uid,
      userName: name || "",
      jobs, reviews, referrals, timeEntries,
      questConfig,
      cycleStart,
      customQuests,
    }).allQuests
      .filter((q) => q.progress >= q.goal && !paidKeys.includes(q.key))
      .reduce((s, q) => s + (q.bonusAmount || 0), 0);
  };
  // Open (still-clocked-in) entries — never claimed by a pay run
  // (payroll-runner skips open rows), so they land in NEXT payroll. Split:
  // a shift running today is normal; one from an earlier day (or past the
  // long-shift limit) is a forgotten clock-out that needs a finish time.
  const openEntriesOf = (p: { id: string; name: string }) =>
    timeEntries.filter((e) => !e.paid_at && e.start_time && !e.end_time && isUsersEntry(e, p));
  const onClockNames = profiles
    .filter((p) => openEntriesOf(p).some((e) => !isStaleOpenEntry(e.entry_date, e.start_time)))
    .map((p) => p.name.split(/\s+/)[0]);
  const onClockNote = onClockNames.length
    ? `${onClockNames.join(", ")} ${onClockNames.length === 1 ? "is" : "are"} still clocked in — the running shift goes in next payroll.`
    : "";
  const staleShiftLines = profiles.flatMap((p) => {
    const stale = openEntriesOf(p).filter((e) => isStaleOpenEntry(e.entry_date, e.start_time));
    if (!stale.length) return [];
    // One line per person, naming their oldest forgotten shift.
    const oldest = stale.reduce((a, b) => (shiftDayMs(b.entry_date) < shiftDayMs(a.entry_date) ? b : a));
    const ms = shiftDayMs(oldest.entry_date);
    const day = Number.isFinite(ms)
      ? new Date(ms).toLocaleDateString(getLang() === "es" ? "es" : "en-US", { weekday: "long", month: "short", day: "numeric" })
      : oldest.entry_date || "";
    return [{ id: p.id, text: t("payroll.staleShift").replace("{name}", p.name.split(/\s+/)[0]).replace("{day}", day) }];
  });

  // Last pay run — the newest pay_history date and the total paid that day.
  const lastRunLine = (() => {
    const last = payHistory[0];
    if (!last?.pay_date) return "";
    const amt = payHistory.filter((p) => p.pay_date === last.pay_date).reduce((s, p) => s + (p.amount || 0), 0);
    const ms = shiftDayMs(last.pay_date);
    const date = Number.isFinite(ms)
      ? new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" })
      : last.pay_date;
    return t("payroll.lastRun").replace("{date}", date).replace("{amt}", Math.round(amt).toLocaleString());
  })();

  // Process All — pays everyone with a rate for their unpaid base hours via
  // the safe, tested auto-run endpoint (same path Auto Payroll uses). Quest
  // bonuses are NOT included; approve those per person below. Idempotent —
  // already-paid hours can't be re-claimed.
  const processAll = async () => {
    if (processAllTotal <= 0) return;
    const n = empRows.filter((r) => r.hasRate).length;
    const ok = await useStore.getState().showConfirm(
      "Process all payroll",
      `Pay ${n} crew with a rate for all unpaid hours — $${processAllTotal.toFixed(2)} total. Quest bonuses aren't included (approve those per person). Safe to run; already-paid hours are never paid twice.${onClockNote ? " " + onClockNote : ""}`,
    );
    if (!ok) return;
    setProcessingAll(true);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      const res = await fetch("/api/payroll/auto-run?force=1", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      // A gateway timeout comes back as an HTML page — never surface the
      // JSON parse error ("Unexpected token <"), just a plain retry note.
      const j = await res.json().catch(() => null);
      const toast = useStore.getState().showToast;
      if (!j || typeof j !== "object") { toast(t("payroll.unreachable"), "error"); return; }
      if (!res.ok || j.error) { toast(j.hint || j.error || `Process failed (${res.status})`, "error"); return; }
      const mine = (j.fired || []).find((f: { id: string }) => f.id === org?.id);
      if (mine) {
        const paidTotal = mine.paid.reduce((s: number, p: { totalPay: number }) => s + p.totalPay, 0);
        const parts = [`Paid ${mine.paid.length} ($${paidTotal.toFixed(2)})`];
        if (mine.skipped.length) {
          const reasons = Array.from(new Set(mine.skipped.map((s: { reason: string }) => s.reason))).join(", ");
          parts.push(`${mine.skipped.length} skipped (${reasons})`);
        }
        parts.push(...notPaidNote(mine.errors));
        toast(parts.join(" · "), mine.errors?.length ? "error" : mine.paid.length ? "success" : "warning");
        await fixStuck(mine.errors);
      } else {
        toast("Ran, but your org wasn't processed.", "warning");
      }
      await loadAll();
    } catch (e) {
      console.error("[Payroll] process all failed", e);
      useStore.getState().showToast(t("payroll.unreachable"), "error");
    } finally {
      setProcessingAll(false);
    }
  };

  return (
    <div className="fi">
      {!embedded && (
        <TopBar title={t("pay.title")} icon="money" color="#22c55e" />
      )}

      {markStub && (
        <div className="sheet-overlay" onClick={() => setMarkStub(null)}>
          <div className="cd sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("payroll.markPaidTitle")}>
            <h4 style={{ fontSize: 17, marginBottom: 4 }}>{t("payroll.markPaidTitle")}</h4>
            <div className="dim" style={{ fontSize: 14, marginBottom: 12 }}>
              {markStub.name} · {markStub.pay_date} · <b style={{ color: "var(--color-success)" }}>${(markStub.amount || 0).toFixed(2)}</b>
            </div>
            <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>{t("payroll.paidHow")}</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {STUB_PAY_METHODS.map((m) => (
                <button key={m} className="bo" style={{ padding: "12px 8px", fontSize: 15 }}
                  onClick={() => { const st = markStub; setMarkStub(null); void setStubPaid(st, m); }}>
                  {t(`payroll.method.${m}`)}
                </button>
              ))}
            </div>
            <button className="bo" onClick={() => setMarkStub(null)} style={{ width: "100%", marginTop: 10, fontSize: 14 }}>{t("common.cancel")}</button>
          </div>
        </div>
      )}

      {/* Auto Payroll — server-side scheduled run (cron hits
          /api/payroll/auto-run). Toggle, day/hour pickers, cadence. */}
      {isOwner && <AutoPayrollPanel />}

      {/* ── Team overview (the mock's payroll surface) — avatar strip,
          summary bar, per-employee rows, and Process All. The per-person
          breakdown + bonus approval lives in "Current Pay" below. ── */}
      {isOwner && (
        <>
          {/* Avatar strip — tap to switch whose pay you're drilling into. */}
          <div style={{ display: "flex", gap: 9, marginBottom: 12, overflowX: "auto", paddingBottom: 2 }}>
            {profiles.map((u) => {
              const on = sel === u.id;
              const initials = (u.name || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
              return (
                <button
                  key={u.id}
                  onClick={() => setSel(u.id)}
                  style={{ flex: "none", width: 48, textAlign: "center", background: "none", border: "none", padding: 0, cursor: "pointer", color: "inherit" }}
                >
                  <div style={{ width: 40, height: 40, borderRadius: "50%", margin: "0 auto 4px", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "Oswald", fontWeight: 600, fontSize: 12, background: avatarBg, color: darkMode ? (on ? "#fff" : "#cdd6e6") : "#5a6175", border: `2px solid ${on ? "var(--color-primary)" : "transparent"}`, boxShadow: on ? "0 0 14px -4px rgba(46,139,255,.85)" : "none" }}>
                    {u.photo_url ? <img src={u.photo_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : initials}
                  </div>
                  <div style={{ fontSize: 11, color: on ? "inherit" : "var(--color-dim)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{(u.name || "").split(/\s+/)[0]}</div>
                </button>
              );
            })}
          </div>

          {/* Team summary bar */}
          <div style={{ display: "flex", background: "linear-gradient(135deg,#14233d,#101a2e)", border: "1px solid #243a5e", borderRadius: 15, padding: "13px 8px", marginBottom: 13 }}>
            {[
              { l: "Staff", v: String(profiles.length) },
              { l: "Unpaid hrs", v: formatHours(teamUnpaidHours) },
              { l: "Cycle total", v: "$" + Math.round(teamCycleTotal).toLocaleString(), c: "var(--color-money)" },
            ].map((s) => (
              <div key={s.l} style={{ flex: 1, textAlign: "center" }}>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", color: "var(--color-dim)" }}>{s.l}</div>
                <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 17, marginTop: 3, color: s.c || (darkMode ? "inherit" : "#fff") }}>{s.v}</div>
              </div>
            ))}
          </div>
          {lastRunLine && (
            <p className="dim" style={{ fontSize: 13, margin: "-5px 2px 12px" }}>{lastRunLine}</p>
          )}

          {/* Employees — unpaid pay per person + status, tap to drill in. */}
          <div className="sl" style={{ display: "inline-flex", alignItems: "center", gap: 6, margin: "2px 1px 8px" }}>
            <Icon name="clients" size={13} /> Employees
          </div>
          {empRows.length === 0 ? (
            dataReady ? (
              <p style={{ fontSize: 14, marginBottom: 12, display: "flex", alignItems: "center", gap: 7, color: "var(--color-success)" }}>
                <Icon name="checkCircle" size={16} color="var(--color-success)" /> {t("payroll.allPaidUp")}
              </p>
            ) : (
              <p className="dim" style={{ fontSize: 13, marginBottom: 12 }}>{t("common.loading")}</p>
            )
          ) : (
            empRows.map((r) => {
              const on = sel === r.id;
              const bonus = bonusToReview(r.id, r.name);
              return (
                <button
                  key={r.id}
                  onClick={() => setSel(r.id)}
                  style={{ width: "100%", display: "flex", alignItems: "center", gap: 11, background: surf, border: `1px solid ${on ? "var(--color-primary)" : surfBorder}`, borderRadius: 13, padding: "10px 12px", marginBottom: 8, cursor: "pointer", color: "inherit", textAlign: "left" }}
                >
                  <span style={{ width: 30, height: 30, borderRadius: "50%", background: avatarBg, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "Oswald", fontWeight: 600, fontSize: 11, color: avatarFg, flex: "none" }}>{r.initials}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>{r.name}</div>
                    <div style={{ fontSize: 11, color: "var(--color-dim)" }}>{formatHours(r.hrs)} · ${r.rate}/hr</div>
                    {/* Bonus waiting on review — tapping the row (this chip
                        included) opens their approval list below. */}
                    {bonus > 0 && (
                      <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 7px", borderRadius: 99, marginTop: 3, display: "inline-flex", alignItems: "center", gap: 4, background: "rgba(245,180,0,.16)", color: "#f5b400" }}>
                        <Icon name="trophy" size={11} color="#f5b400" /> {t("payroll.bonusToReview").replace("{amt}", Math.round(bonus).toLocaleString())}
                      </span>
                    )}
                    {(() => {
                      // Processed in the last 30 days but not marked paid out yet.
                      const owed = unpaidRecentStubs(r.id);
                      if (!owed.length) return null;
                      const amt = owed.reduce((s2, h) => s2 + (h.amount || 0), 0);
                      return (
                        <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 7px", borderRadius: 99, marginTop: 3, marginLeft: bonus > 0 ? 4 : 0, display: "inline-flex", alignItems: "center", gap: 4, background: "rgba(46,139,255,.16)", color: "#6fb0ff" }}>
                          <Icon name="money" size={11} color="#6fb0ff" /> {t("payroll.stubsToPay").replace("{n}", String(owed.length)).replace("{amt}", Math.round(amt).toLocaleString())}
                        </span>
                      );
                    })()}
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 14 }}>${Math.round(r.amount).toLocaleString()}</div>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 6px", borderRadius: 99, marginTop: 3, display: "inline-block", background: r.hasRate ? "rgba(0,204,102,.16)" : "rgba(255,136,0,.16)", color: r.hasRate ? "#3ee08f" : "#ffb15e" }}>{r.hasRate ? "Ready" : "No rate"}</span>
                  </div>
                </button>
              );
            })
          )}

          {onClockNote && (
            <p className="dim" style={{ fontSize: 12, margin: "0 2px 8px", display: "flex", alignItems: "center", gap: 6 }}>
              <Icon name="time" size={13} /> {onClockNote}
            </p>
          )}
          {/* Forgotten clock-outs — fixed in Time → Crew (Set finish time). */}
          {staleShiftLines.map((l) => (
            <p key={l.id} style={{ fontSize: 13, margin: "0 2px 8px", display: "flex", alignItems: "flex-start", gap: 6, color: "#ffb15e" }}>
              <span style={{ flexShrink: 0, marginTop: 1, display: "inline-flex" }}><Icon name="warn" size={14} color="#ffb15e" /></span>
              {l.text}
            </p>
          ))}
          {/* Process All — base pay for everyone with a rate (no bonuses). */}
          <button
            onClick={processAll}
            disabled={processingAll || processAllTotal <= 0}
            className="bg"
            style={{ width: "100%", marginTop: 4, marginBottom: 14, fontSize: 14, fontFamily: "Oswald", fontWeight: 600, letterSpacing: ".4px", padding: 13, borderRadius: 13, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, opacity: processingAll || processAllTotal <= 0 ? 0.5 : 1 }}
          >
            <Icon name="money" size={16} /> {processingAll ? "Processing…" : `Process all · $${Math.round(processAllTotal).toLocaleString()}`}
          </button>
        </>
      )}

      {/* Pay-run block — the selected employee's detail: stats, quest-bonus
          approval, by-job breakdown, and per-person Process Pay. */}
      <PayrollSection
        title="Current Pay"
        subtitle={`${selUser.name} · ${formatHours(totalHrs)} · $${totalPay.toFixed(2)}`}
        storageKey="payroll.main.collapsed"
        defaultCollapsed={false}
      >

      {/* Stats */}
      <div style={{ display: "grid", gridTemplateColumns: totalBonus > 0 ? "1fr 1fr 1fr 1fr" : "1fr 1fr 1fr", gap: 10, marginBottom: 14 }}>
        <div className="cd" style={{ textAlign: "center" }}>
          <div className="sl">Hours</div>
          <div className="sv" style={{ color: "var(--color-primary)" }}>{formatHours(totalHrs)}</div>
        </div>
        <div className="cd" style={{ textAlign: "center" }}>
          <div className="sl">Rate</div>
          <div className="sv">{selRate > 0 ? `$${selRate}/hr` : t("timer.noRate")}</div>
        </div>
        {totalBonus > 0 && (
          <div className="cd statusstrip" style={{ textAlign: "center", ["--c" as any]: "var(--color-warning)" }}>
            <div className="sl">Bonus</div>
            <div className="sv" style={{ color: "var(--color-warning)" }}>${totalBonus}</div>
          </div>
        )}
        <div className="cd" style={{ textAlign: "center" }}>
          <div className="sl">Total</div>
          <div className="sv" style={{ color: "var(--color-success)" }}>${totalPay.toFixed(2)}</div>
        </div>
      </div>

      {/* Quest bonuses earned — admin must approve before they're added to pay */}
      {earnedQuests.length > 0 && (
        <div className="cd mb statusstrip" style={{ ["--c" as any]: "var(--color-warning)" }}>
          <h4 style={{ fontSize: 15, marginBottom: 6, color: "var(--color-warning)", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Icon name="trophy" size={15} color="var(--color-warning)" /> Quest Bonuses — Pending Review ({earnedQuests.length})
          </h4>
          {earnedQuests.map((q) => {
            const approved = approvedBonusKeys.has(q.key);
            return (
              <div
                key={q.key}
                className="sep"
                style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 14, gap: 8 }}
              >
                {isOwner ? (
                  <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", flex: 1 }}>
                    <input
                      type="checkbox"
                      checked={approved}
                      onChange={(e) => {
                        setApprovedBonusKeys((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(q.key);
                          else next.delete(q.key);
                          return next;
                        });
                      }}
                    />
                    <span style={{ color: approved ? "var(--color-success)" : undefined }}>
                      {q.name}
                    </span>
                    {approved && <span style={{ fontSize: 12, color: "var(--color-success)", fontFamily: "Oswald" }}>APPROVED</span>}
                  </label>
                ) : (
                  <span style={{ flex: 1 }}>
                    {q.name}
                    <span className="dim" style={{ marginLeft: 6, fontSize: 12, fontFamily: "Oswald" }}>PENDING</span>
                  </span>
                )}
                <span style={{ color: approved ? "var(--color-success)" : "#888", fontFamily: "Oswald" }}>${q.bonus}</span>
                {isOwner && (
                  <button
                    className="iconbtn"
                    onClick={() => void dismissBonus(q)}
                    aria-label={`${t("payroll.dismissBonus")} ${q.name}`}
                    title={t("payroll.dismissBonus")}
                  >
                    <Icon name="close" size={15} />
                  </button>
                )}
              </div>
            );
          })}
          <div className="dim" style={{ fontSize: 14, marginTop: 6 }}>
            {isOwner
              ? "Check each bonus to approve it for this pay cycle. Unchecked bonuses stay pending and can be reviewed again later."
              : "Bonuses are reviewed by management before payout."}
          </div>
        </div>
      )}

      {/* By Job */}
      <div className="cd mb">
        <div className="row">
          <h4 style={{ fontSize: 15 }}>{t("pay.byJob")}</h4>
          <div style={{ flex: 1 }} />
          {isOwner && (
            <div className="row" style={{ gap: 6 }}>
              <button
                className="bo"
                onClick={notifyUpcomingPay}
                disabled={processing || !entries.length}
                title="Email this employee a preview of what they're going to be paid (no pay stub generated yet)"
                style={{
                  fontSize: 14,
                  padding: "5px 10px",
                  opacity: processing || !entries.length ? 0.5 : 1,
                }}
              >
                <Icon name="send" size={13} /> Notify
              </button>
              <button
                className="bg"
                onClick={processPay}
                disabled={processing || !entries.length}
                style={{
                  fontSize: 14,
                  padding: "5px 12px",
                  opacity: processing || !entries.length ? 0.5 : 1,
                }}
              >
                {processing ? "Processing..." : t("pay.processPay")}
              </button>
            </div>
          )}
        </div>

        {Object.keys(byJob).length === 0 ? (
          <p className="dim" style={{ fontSize: 14, marginTop: 6 }}>{t("pay.noEntries")}</p>
        ) : (
          Object.entries(byJob).map(([job, hrs]) => (
            <div
              key={job}
              className="sep"
              style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}
            >
              <span>{job}</span>
              <span>
                {formatHours(hrs)} →{" "}
                <span style={{ color: "var(--color-success)" }}>
                  ${(hrs * selRate).toFixed(2)}
                </span>
              </span>
            </div>
          ))
        )}
      </div>
      </PayrollSection>

      {/* Payment History — collapsible, default collapsed (reference data
          for re-printing / re-emailing past stubs, not the primary surface). */}
      {userPayHistory.length > 0 && (
        <PayrollSection
          title={t("pay.history")}
          subtitle={`${userPayHistory.length} ${userPayHistory.length === 1 ? "stub" : "stubs"}`}
          storageKey="payroll.timelogs.collapsed"
          defaultCollapsed={true}
        >
          {userPayHistory.map((p) => {
            const isOpen = openPay === p.id;
            let jobDetails: { job: string; hrs: number; amount: number }[] = [];
            let bonusDetails: { name: string; amount: number }[] = [];
            let savedRate: number | undefined;
            let savedStubNum: string | undefined;
            let savedStubHtml: string | undefined;
            try {
              if (p.details) {
                const parsed = JSON.parse(p.details);
                // Support both old format (array) and new format (object with jobs+bonuses+stubHtml)
                if (Array.isArray(parsed)) jobDetails = parsed;
                else {
                  jobDetails = parsed.jobs || [];
                  bonusDetails = parsed.bonuses || [];
                  savedRate = parsed.rate;
                  savedStubNum = parsed.stubNum;
                  savedStubHtml = parsed.stubHtml;
                }
              }
            } catch { /* ignore */ }

            // Reconstruct stub HTML on the fly for legacy pay_history rows
            // that don't have it saved. Uses the rate captured at process
            // time when available, else the employee's current rate (best
            // effort — older entries from before the schema change).
            const rateForStub = savedRate ?? selUser.rate ?? 55;
            const laborForStub = (p.hours || 0) * rateForStub;
            const bonusForStub = bonusDetails.reduce((s, b) => s + (b.amount || 0), 0);
            const stubInput: StubInput = {
              empName: p.name || selUser.name,
              empNum: selUser.emp_num || "",
              rate: rateForStub,
              payDate: p.pay_date || new Date().toLocaleDateString(),
              stubNum: savedStubNum || ("PS-" + String(p.id ?? "").slice(0, 6).toUpperCase()),
              totalHrs: p.hours || 0,
              laborPay: laborForStub,
              totalBonus: bonusForStub,
              totalPay: p.amount || 0,
              jobs: jobDetails,
              bonuses: bonusDetails,
              org: org || {},
            };
            const stubHtml = () => savedStubHtml || buildStubHtml(stubInput);

            const handlePrint = () => {
              if (!openPrint(stubHtml())) {
                useStore.getState().showToast("Allow popups to print pay stub", "error");
              }
            };
            const handleDownload = () => {
              const safe = stubInput.empName.replace(/[^\w\s-]/g, "").replace(/\s+/g, "-");
              const datePart = (p.pay_date || "").replace(/[^\w-]/g, "-");
              downloadHtmlFile(stubHtml(), `paystub-${safe}-${datePart}.html`);
              useStore.getState().showToast("Pay stub downloaded", "success");
            };
            const handleEmail = () => {
              const target = selUser.id === p.user_id ? selUser.email : profiles.find((u) => u.id === p.user_id)?.email;
              if (!target) {
                useStore.getState().showToast("No email on file for this employee", "warning");
                return;
              }
              const subject = encodeURIComponent(`Pay Stub — ${p.pay_date}`);
              const lines = [
                `Hi ${stubInput.empName},`,
                ``,
                `Your pay stub for ${p.pay_date}:`,
                ``,
                `Hours: ${stubInput.totalHrs.toFixed(1)}`,
                `Rate: $${stubInput.rate}/hr`,
                `Total: $${stubInput.totalPay.toFixed(2)}`,
                ``,
                ...stubInput.jobs.map((j) => `  ${j.job}: ${j.hrs.toFixed(1)}h → $${j.amount.toFixed(2)}`),
                ...(stubInput.bonuses.length ? ["", "Bonuses:", ...stubInput.bonuses.map((b) => `  ★ ${b.name}: $${b.amount.toFixed(2)}`)] : []),
                ``,
                `The full stub is saved in the app — you can also re-print or download it any time.`,
                ``,
                `Thank you,`,
                `${useStore.getState().org?.name || "Management"}`,
              ].join("\n");
              window.open(`mailto:${target}?subject=${subject}&body=${encodeURIComponent(lines)}`, "_self");
            };

            return (
              <div key={p.id} style={{ marginBottom: 4 }}>
                <div
                  onClick={() => setOpenPay(isOpen ? null : p.id)}
                  className="sep"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 14,
                    cursor: "pointer",
                    alignItems: "center",
                  }}
                >
                  <span>{p.pay_date}</span>
                  <span>{formatHours(p.hours || 0)} · {p.entries || 0} entries</span>
                  <span style={{ color: "var(--color-success)", fontFamily: "Oswald" }}>
                    ${(p.amount || 0).toFixed(2)}
                  </span>
                  {p.paid_at ? (
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!isOwner) return;
                        if (await useStore.getState().showConfirm(t("payroll.unmarkPaidTitle"), t("payroll.unmarkPaidBody").replace("{date}", p.pay_date), { confirmLabel: t("payroll.unmarkPaid") })) void setStubPaid(p, null);
                      }}
                      title={new Date(p.paid_at).toLocaleDateString()}
                      style={{ fontSize: 12, fontWeight: 700, padding: "3px 9px", borderRadius: 99, border: "none", background: "rgba(0,204,102,.16)", color: "#3ee08f", display: "inline-flex", alignItems: "center", gap: 4, cursor: isOwner ? "pointer" : "default" }}
                    >
                      <Icon name="check" size={12} color="#3ee08f" /> {t("payroll.paidChip")}
                    </button>
                  ) : isOwner ? (
                    <button
                      className="bg"
                      onClick={(e) => { e.stopPropagation(); setMarkStub(p); }}
                      style={{ fontSize: 12.5, padding: "4px 10px" }}
                    >
                      {t("payroll.markPaid")}
                    </button>
                  ) : (
                    <span style={{ fontSize: 12, fontWeight: 700, padding: "3px 9px", borderRadius: 99, background: "rgba(255,136,0,.16)", color: "#ffb15e" }}>{t("payroll.notPaidYet")}</span>
                  )}
                  <span style={{ fontSize: 14, color: "#888" }}>{isOpen ? "▲" : "▼"}</span>
                </div>
                {isOpen && (
                  <div className="statusstrip" style={{ padding: "6px 0 6px 12px", ["--c" as any]: "var(--color-primary)" }}>
                    {p.paid_at && (
                      <div style={{ fontSize: 13, color: "#3ee08f", marginBottom: 4 }}>
                        {t("payroll.paidOn").replace("{date}", new Date(p.paid_at).toLocaleDateString()).replace("{method}", p.paid_method ? t(`payroll.method.${p.paid_method}`) : "")}
                      </div>
                    )}
                    {jobDetails.length > 0 ? (
                      jobDetails.map((d, i) => (
                        <div
                          key={i}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 15,
                            padding: "2px 0",
                          }}
                        >
                          <span style={{ color: "var(--color-primary)" }}>{d.job}</span>
                          <span>
                            {formatHours(d.hrs)} → <span style={{ color: "var(--color-success)" }}>${d.amount.toFixed(2)}</span>
                          </span>
                        </div>
                      ))
                    ) : (
                      <span className="dim" style={{ fontSize: 13 }}>No job breakdown saved</span>
                    )}
                    {bonusDetails.length > 0 && (
                      <>
                        <div style={{ fontSize: 14, color: "var(--color-warning)", fontWeight: 600, marginTop: 6, marginBottom: 2 }}>🎯 Quest Bonuses</div>
                        {bonusDetails.map((b, bi) => (
                          <div key={bi} style={{ display: "flex", justifyContent: "space-between", fontSize: 15, padding: "1px 0" }}>
                            <span>{b.name}</span>
                            <span style={{ color: "var(--color-success)" }}>${b.amount.toFixed(2)}</span>
                          </div>
                        ))}
                      </>
                    )}
                    {/* Per-row actions: print / download / email. Available
                        to admins (acting on an employee's stub) AND to
                        employees on their own stubs (so they can grab a
                        copy any time without admin involvement). */}
                    <div className="row" style={{ marginTop: 10, gap: 6, flexWrap: "wrap" }}>
                      <button
                        className="bo"
                        onClick={handlePrint}
                        title="Open the pay stub in a print window"
                        style={{ fontSize: 13, padding: "4px 10px" }}
                      >
                        🖨 Print
                      </button>
                      <button
                        className="bo"
                        onClick={handleDownload}
                        title="Save the pay stub as an .html file (open / save-as-PDF locally)"
                        style={{ fontSize: 13, padding: "4px 10px" }}
                      >
                        📥 Download
                      </button>
                      <button
                        className="bo"
                        onClick={handleEmail}
                        title="Email the pay stub to the employee on file"
                        style={{ fontSize: 13, padding: "4px 10px" }}
                      >
                        ✉ Email
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </PayrollSection>
      )}
    </div>
  );
}

/** Local midnight (ms) of an entry_date / pay_date — "M/D/YYYY" (how the
 *  app and the pay runner write them) or "YYYY-MM-DD". NaN if unparseable. */
function shiftDayMs(d?: string | null): number {
  if (!d) return NaN;
  if (d.includes("/")) {
    const [m, day, y] = d.split("/").map((n) => parseInt(n, 10));
    return new Date(y, m - 1, day).getTime();
  }
  const iso = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3]).getTime();
  return NaN;
}

/* ── Auto Payroll Panel ─────────────────────────────────────────────
   Owner-only. Toggles auto_payroll_enabled and exposes day-of-week,
   hour-of-day, and cadence. Persists onChange so Bernard can flip a
   field and walk away without a Save button. Next-run preview is
   computed locally; the actual fire happens server-side via
   /api/payroll/auto-run (Vercel cron). */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOUR_PRESETS = [6, 9, 12, 17, 21];

function fmtHour(h: number): string {
  const ampm = h >= 12 ? "PM" : "AM";
  const display = h % 12 === 0 ? 12 : h % 12;
  return `${display}:00 ${ampm}`;
}

function computeNextRun(day: number, hour: number, cadence: "weekly" | "biweekly", lastRunIso?: string): Date {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  // Days until target day (0..6)
  let delta = (day - now.getDay() + 7) % 7;
  if (delta === 0 && next <= now) delta = 7;
  next.setDate(now.getDate() + delta);
  // Biweekly: push forward another week if last run was less than 14 days ago
  if (cadence === "biweekly" && lastRunIso) {
    const last = new Date(lastRunIso);
    const diffDays = (next.getTime() - last.getTime()) / 86_400_000;
    if (diffDays < 14) next.setDate(next.getDate() + 7);
  }
  return next;
}

function AutoPayrollPanel() {
  const org = useStore((s) => s.org);
  const loadAll = useStore((s) => s.loadAll);
  const [busy, setBusy] = useState(false);
  const [collapsed, toggleCollapsed] = useCollapsed("payroll.autopayroll.collapsed", true);

  if (!org) return null;

  const enabled = org.auto_payroll_enabled === true;
  const day = typeof org.auto_payroll_day === "number" ? org.auto_payroll_day : 5;
  const hour = typeof org.auto_payroll_hour === "number" ? org.auto_payroll_hour : 17;
  const cadence: "weekly" | "biweekly" = org.auto_payroll_cadence === "biweekly" ? "biweekly" : "weekly";
  const lastRun = org.auto_payroll_last_run;

  const patch = async (fields: Partial<typeof org>) => {
    setBusy(true);
    try {
      await db.patch("organizations", org.id, fields);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  // Fire the EXACT scheduled job right now (force=1 bypasses the day +
  // cadence gates) and report what happened in plain language. This is
  // the diagnostic: if this pays the crew but the schedule doesn't, the
  // day/cadence is the issue; if it skips people for "no pay rate", that's
  // the fix. Safe to tap repeatedly — already-paid hours are never re-paid.
  const runNow = async () => {
    const ok = await useStore.getState().showConfirm(
      "Run Auto Payroll now?",
      "Pays every crew member who has a pay rate set, for all their unpaid hours (no quest bonuses). Safe to run anytime — already-paid hours are never paid twice.",
    );
    if (!ok) return;
    setBusy(true);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      const res = await fetch("/api/payroll/auto-run?force=1", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      // Gateway timeout = an HTML page, not JSON → plain retry note.
      const j = await res.json().catch(() => null);
      const toast = useStore.getState().showToast;
      if (!j || typeof j !== "object") {
        toast(t("payroll.unreachable"), "error");
        return;
      }
      if (!res.ok || j.error) {
        toast(j.hint || j.error || `Run failed (${res.status})`, "error");
        return;
      }
      const mine = (j.fired || []).find((f: { id: string }) => f.id === org.id);
      if (!mine) {
        toast("Ran, but your org wasn't processed — make sure Auto Payroll is enabled and saved.", "warning");
      } else {
        const paidTotal = mine.paid.reduce((s: number, p: { totalPay: number }) => s + p.totalPay, 0);
        const parts = [`Paid ${mine.paid.length} ($${paidTotal.toFixed(2)})`];
        if (mine.skipped.length) {
          const reasons = Array.from(
            new Set(mine.skipped.map((s: { reason: string }) => s.reason)),
          ).join(", ");
          parts.push(`${mine.skipped.length} skipped (${reasons})`);
        }
        parts.push(...notPaidNote(mine.errors));
        toast(parts.join(" · "), mine.errors?.length ? "error" : mine.paid.length ? "success" : "warning");
        await fixStuck(mine.errors);
      }
      await loadAll();
    } catch (e) {
      console.error("[Payroll] run now failed", e);
      useStore.getState().showToast(t("payroll.unreachable"), "error");
    } finally {
      setBusy(false);
    }
  };

  const nextRun = computeNextRun(day, hour, cadence, lastRun);
  const nextRunStr = nextRun.toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric",
  }) + ", " + fmtHour(hour);
  const lastRunStr = lastRun
    ? new Date(lastRun).toLocaleDateString("en-US", {
        weekday: "short", month: "short", day: "numeric",
        hour: "numeric", minute: "2-digit",
      })
    : null;
  // Compact schedule string for the collapsed header badge — "Sun 6 AM
  // weekly" rather than the verbose next-run sentence. Drops minutes
  // since the picker only offers on-the-hour presets.
  const badgeLabel = enabled
    ? `ON · ${DAY_NAMES[day]} ${fmtHourCompact(hour)} ${cadence}`
    : "OFF";

  return (
    <div className="cd mb statusstrip" style={{ ["--c" as any]: enabled ? "var(--color-success)" : "#888" }}>
      <button
        type="button"
        onClick={toggleCollapsed}
        className="row"
        aria-expanded={!collapsed}
        style={{
          width: "100%",
          background: "transparent",
          border: 0,
          padding: 0,
          textAlign: "left",
          alignItems: "center",
          cursor: "pointer",
          color: "inherit",
        }}
      >
        <h4 style={{ fontSize: 15, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon name="refresh" size={14} color="var(--color-success)" /> Auto Payroll
        </h4>
        <span
          style={{
            fontSize: 12,
            padding: "2px 8px",
            borderRadius: 8,
            background: enabled ? "var(--color-success)22" : "#88888822",
            color: enabled ? "var(--color-success)" : "#888",
            fontFamily: "Oswald",
            letterSpacing: ".05em",
            marginLeft: 8,
            whiteSpace: "nowrap",
            textTransform: "uppercase",
          }}
        >
          {badgeLabel}
        </span>
        <div style={{ flex: 1 }} />
        <Icon name={collapsed ? "expand" : "collapse"} size={16} color="#888" />
      </button>

      {!collapsed && (
        <div style={{ marginTop: 10 }}>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", marginBottom: 8 }}
          >
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy}
              onChange={(e) => patch({ auto_payroll_enabled: e.target.checked })}
            />
            <span style={{ fontSize: 14, color: enabled ? "var(--color-success)" : "#888", fontFamily: "Oswald" }}>
              {enabled ? "ENABLED" : "DISABLED"}
            </span>
          </label>

          <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>
            Runs payroll automatically on a schedule. Approve quest bonuses ahead of time — auto-runs include unpaid time entries only (no quest bonuses) for the configured day.
          </div>

          {enabled && (
            <>
              <div className="g2 mb">
                <div>
                  <label className="sl">Day</label>
                  <select
                    value={day}
                    disabled={busy}
                    onChange={(e) => patch({ auto_payroll_day: parseInt(e.target.value, 10) })}
                    style={{ marginTop: 4, width: "100%" }}
                  >
                    {DAY_NAMES.map((n, i) => (
                      <option key={i} value={i}>{n}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="sl">Time</label>
                  <select
                    value={hour}
                    disabled={busy}
                    onChange={(e) => patch({ auto_payroll_hour: parseInt(e.target.value, 10) })}
                    style={{ marginTop: 4, width: "100%" }}
                  >
                    {HOUR_PRESETS.map((h) => (
                      <option key={h} value={h}>{fmtHour(h)}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mb">
                <label className="sl">Cadence</label>
                <div className="row" style={{ gap: 6, marginTop: 4 }}>
                  {(["weekly", "biweekly"] as const).map((c) => (
                    <button
                      key={c}
                      onClick={() => patch({ auto_payroll_cadence: c })}
                      disabled={busy}
                      style={{
                        flex: 1,
                        padding: "6px 10px",
                        fontSize: 14,
                        fontFamily: "Oswald",
                        borderRadius: 6,
                        background: cadence === c ? "var(--color-primary)" : "transparent",
                        color: cadence === c ? "#fff" : "#888",
                        border: `1px solid ${cadence === c ? "var(--color-primary)" : "#ddd"}`,
                        cursor: busy ? "default" : "pointer",
                        textTransform: "capitalize",
                      }}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ fontSize: 14 }}>
                <div><span className="dim">Next run:</span> <b>{nextRunStr}</b></div>
                {lastRunStr && (
                  <div className="dim" style={{ fontSize: 13, marginTop: 2 }}>
                    Last run: {lastRunStr}
                  </div>
                )}
              </div>

              <button
                onClick={runNow}
                disabled={busy}
                className="bo"
                style={{ width: "100%", marginTop: 12, fontSize: 14, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
              >
                <Icon name="pay" size={14} />
                {busy ? "Running…" : t("payroll.runNow")}
              </button>
              <div className="dim" style={{ fontSize: 12.5, marginTop: 5, lineHeight: 1.5 }}>
                Runs the scheduled job immediately and reports who got paid or skipped. If this pays the crew but the schedule doesn&apos;t, the day/cadence is the issue. If crew are skipped for &quot;no pay rate&quot;, set their hourly rate in Team.
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Persist a section's collapsed/expanded state across reloads. Returns
 *  [collapsed, toggle]. Storage key should namespace the section, e.g.
 *  "payroll.autopayroll.collapsed". Safe on SSR — falls back to the
 *  default if window/localStorage isn't available. */
function useCollapsed(storageKey: string, defaultCollapsed: boolean): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return defaultCollapsed;
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored === "true") return true;
      if (stored === "false") return false;
    } catch { /* localStorage may be unavailable (private mode, etc.) */ }
    return defaultCollapsed;
  });
  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem(storageKey, String(next)); } catch { /* ignore */ }
      return next;
    });
  };
  return [collapsed, toggle];
}

/** Compact hour label for the collapsed Auto Payroll badge — "6 AM",
 *  "5 PM". The full picker uses fmtHour ("6:00 AM") with minutes. */
function fmtHourCompact(h: number): string {
  const ampm = h >= 12 ? "PM" : "AM";
  const display = h % 12 === 0 ? 12 : h % 12;
  return `${display} ${ampm}`;
}

/** Collapsible section wrapper for the page-level Payroll cards. Renders
 *  a click-toggleable header (title + optional subtitle/badge + chevron)
 *  and shows children only when expanded. Used for the main pay-run
 *  block and the payment history list. */
function PayrollSection({
  title,
  subtitle,
  storageKey,
  defaultCollapsed,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  storageKey: string;
  defaultCollapsed: boolean;
  children: React.ReactNode;
}) {
  const [collapsed, toggle] = useCollapsed(storageKey, defaultCollapsed);
  return (
    <div className="cd mb">
      <button
        type="button"
        onClick={toggle}
        className="row"
        aria-expanded={!collapsed}
        style={{
          width: "100%",
          background: "transparent",
          border: 0,
          padding: 0,
          textAlign: "left",
          alignItems: "center",
          cursor: "pointer",
          color: "inherit",
        }}
      >
        <h4 style={{ fontSize: 15 }}>{title}</h4>
        {subtitle && (
          <span className="dim" style={{ fontSize: 13, marginLeft: 8, fontFamily: "Oswald", letterSpacing: ".04em" }}>
            {subtitle}
          </span>
        )}
        <div style={{ flex: 1 }} />
        <Icon name={collapsed ? "expand" : "collapse"} size={16} color="#888" />
      </button>
      {!collapsed && <div style={{ marginTop: 10 }}>{children}</div>}
    </div>
  );
}
