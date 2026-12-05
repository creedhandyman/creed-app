"use client";
import { useState } from "react";
import { useStore } from "@/lib/store";
import { db } from "@/lib/supabase";
import { wrapPrint, openPrint } from "@/lib/print-template";
import { formatHours } from "@/lib/dates";
import { profitSnapshot, makeInRange, makeEntryPay, jobRevenue } from "@/lib/financials";
import { useRefundAdjust } from "@/lib/use-refund-adjust";
import { Icon } from "../Icon";
import TopBar from "@/components/TopBar";
import { t } from "@/lib/i18n";
import { goWithIntent } from "@/lib/nav-intent";
import QuickBooksExportSheet from "@/components/QuickBooksExportSheet";

type Range = "week" | "month" | "quarter" | "year" | "all";

interface MileageRow {
  id: string;
  trip_date: string;
  total_miles: number;
}

export default function Financials({ setPage, embedded }: { setPage: (p: string) => void; embedded?: boolean }) {
  const jobs = useStore((s) => s.jobs);
  const timeEntries = useStore((s) => s.timeEntries);
  const profiles = useStore((s) => s.profiles);
  const reviews = useStore((s) => s.reviews);
  const customers = useStore((s) => s.customers);
  const receipts = useStore((s) => s.receipts);
  const darkMode = useStore((s) => s.darkMode);
  const org = useStore((s) => s.org);
  const user = useStore((s) => s.user);
  const [qbOpen, setQbOpen] = useState(false);
  const canExport = user?.role === "owner" || user?.role === "manager";
  // Goodwill / partial refunds come off revenue (lib/financials jobRevenue).
  const refunds = useRefundAdjust(canExport);

  const [range, setRange] = useState<Range>("month");
  const [printing, setPrinting] = useState(false);
  // The deeper charts (jobs/week, by trade, team, top clients, quick stats)
  // fold under "More detail" — collapsed by default, remembered per phone.
  const [showDetail, setShowDetail] = useState<boolean>(() => {
    try { return localStorage.getItem("c_fin_detail") === "1"; } catch { return false; }
  });
  const toggleDetail = () => {
    setShowDetail((prev) => {
      const next = !prev;
      try { localStorage.setItem("c_fin_detail", next ? "1" : "0"); } catch { /* */ }
      return next;
    });
  };

  // Date filter
  const now = new Date();
  const rangeStart = (() => {
    const d = new Date(now);
    if (range === "week") { d.setDate(d.getDate() - 7); return d; }
    // "Month" = CALENDAR month-to-date, not rolling 30 days — it has to be
    // the same window as the Ops hub KPIs + the dashboard's Revenue·mo, or
    // the number teased there never matches what this screen opens on.
    if (range === "month") return new Date(d.getFullYear(), d.getMonth(), 1);
    if (range === "quarter") { d.setMonth(d.getMonth() - 3); return d; }
    if (range === "year") { d.setFullYear(d.getFullYear() - 1); return d; }
    return new Date(2020, 0, 1); // all
  })();

  // All revenue / crew-cost / materials / profit math comes from the shared
  // profitSnapshot (src/lib/financials.ts) — the Ops hub KPIs read the same
  // function, so the two screens can't disagree on what "Net profit" means.
  // (They used to: different window AND formula.) Jobs anchor on job_date
  // (work date) falling back to created_at; archived jobs are excluded so
  // they don't deflate close rate or inflate "quote value".
  const inRange = makeInRange(rangeStart);
  const entryPay = makeEntryPay(profiles);
  const {
    rangeJobs, completed, completedRevenue, rangeEntries,
    crewCost, crewCostPaid, crewCostOwed, crewCostOnCompleted, crewCostOnActive,
    periodReceipts, actualMaterialsSpent, materialsCharged, materialsForProfit,
    netProfit: profit,
  } = profitSnapshot({ jobs, timeEntries, receipts, profiles, rangeStart, refunds });
  const totalMaterials = materialsCharged;

  // One-sentence headline — always THIS calendar month so far, whatever
  // period pill is picked (same shared snapshot; reused when the pill IS
  // month). "Waiting to be paid" = every open invoice, the A/R card's total.
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthSnap = range === "month"
    ? { completedRevenue, netProfit: profit }
    : profitSnapshot({ jobs, timeEntries, receipts, profiles, rangeStart: monthStart, refunds });
  // What's still owed on a job = total minus what's already in (a deposit
  // paid before invoicing) — the same balance Jobs → Billing and Home show,
  // so the headline, the A/R card and the screen it opens agree.
  const balanceDue = (j: { total?: number; amount_paid?: number }) =>
    Math.max(0, Math.round(((j.total || 0) - (Number(j.amount_paid) || 0)) * 100) / 100);
  const owedNow = jobs
    .filter((j) => j.status === "invoiced" && !j.archived)
    .reduce((s, j) => s + balanceDue(j), 0);
  const roundMoney = (n: number) => Math.round(n).toLocaleString();
  // The template carries the "$" right before {kept}: swap both together so a
  // loss month reads "-$850", not "$-850". (Function replacer: a "$" in the
  // replacement string would otherwise be read as a replace pattern.)
  const keptRounded = Math.round(monthSnap.netProfit);
  const keptMoney = (keptRounded < 0 ? "-$" : "$") + Math.abs(keptRounded).toLocaleString();
  const headline = t("fin.headline")
    .replace("{month}", now.toLocaleDateString("en-US", { month: "long" }))
    .replace("{earned}", roundMoney(monthSnap.completedRevenue))
    .replace("${kept}", () => keptMoney)
    .replace("{owed}", roundMoney(owedNow));

  // A/R card → Jobs, Billing tab filtered to unpaid (one-shot handoff Jobs
  // reads on mount).
  const openUnpaidJobs = () => {
    goWithIntent(setPage, { page: "jobs", tab: "billing", filter: "unpaid" });
  };

  // Status buckets. "Issued quotes" = anything past the lead/inspection
  // intake stage (i.e. an actual estimate was sent or could be). "Accepted"
  // = the customer said yes (anything from accepted onward). The previous
  // version counted leads as accepted via `status !== "quoted"`, which
  // double-inflated the close rate.
  const ACCEPTED_STATUSES = ["accepted", "scheduled", "active", "complete", "invoiced", "paid"];
  const issuedQuotes = rangeJobs.filter((j) => j.status !== "lead" && j.status !== "inspection");
  const accepted = rangeJobs.filter((j) => ACCEPTED_STATUSES.includes(j.status));
  const paid = rangeJobs.filter((j) => j.status === "paid");
  const invoiced = rangeJobs.filter((j) => j.status === "invoiced");
  const leads = rangeJobs.filter((j) => j.status === "lead");

  // Revenue
  const totalQuoteValue = issuedQuotes.reduce((s, j) => s + (j.total || 0), 0);
  const paidRevenue = paid.reduce((s, j) => s + jobRevenue(j, refunds), 0);
  const outstandingInvoices = invoiced.reduce((s, j) => s + (j.total || 0), 0);
  const totalLaborCharged = completed.reduce((s, j) => s + (j.total_labor || 0), 0);

  // Conversion funnel — close rate is "of quotes I actually sent, how many
  // were accepted?". Denominator must be issuedQuotes, NOT rangeJobs (which
  // would include leads that haven't been quoted yet).
  const closeRate = issuedQuotes.length > 0 ? Math.round((accepted.length / issuedQuotes.length) * 100) : 0;
  const avgJobSize = completed.length > 0 ? Math.round(completedRevenue / completed.length) : 0;

  // Revenue by trade
  const byTrade: Record<string, { revenue: number; jobs: number }> = {};
  completed.forEach((j) => {
    const trade = j.trade || "General";
    if (!byTrade[trade]) byTrade[trade] = { revenue: 0, jobs: 0 };
    byTrade[trade].revenue += jobRevenue(j, refunds);
    byTrade[trade].jobs++;
  });
  const tradeEntries = Object.entries(byTrade).sort((a, b) => b[1].revenue - a[1].revenue);
  const maxTradeRevenue = tradeEntries.length ? tradeEntries[0][1].revenue : 1;

  // Hours + pay per tech (display) — entryPay is the same basis the shared
  // snapshot uses for crewCost, so the per-person rows sum to the Crew cost
  // card (recorded amount, falling back to hrs × current rate for legacy
  // rows that predate the amount column).
  const byTech: Record<string, { hours: number; pay: number }> = {};
  rangeEntries.forEach((e) => {
    const name = e.user_name || "Unknown";
    if (!byTech[name]) byTech[name] = { hours: 0, pay: 0 };
    byTech[name].hours += e.hours || 0;
    byTech[name].pay += entryPay(e);
  });
  const techEntries = Object.entries(byTech).sort((a, b) => b[1].hours - a[1].hours);

  // Top clients — group by customer_id when the job is linked to a real
  // Customer row (the new CRM entity), falling back to the free-text
  // `client` name field for legacy / unlinked jobs. Two jobs with slightly
  // different name spellings ("John Doe" vs "john doe") used to split into
  // two rows; matching by id collapses those into one when both jobs are
  // linked to the same customer.
  const byClient: Record<string, { name: string; revenue: number; jobs: number }> = {};
  completed.forEach((j) => {
    const id = j.customer_id || `name:${(j.client || "Walk-in").toLowerCase().trim()}`;
    const displayName = j.customer_id
      ? customers.find((c) => c.id === j.customer_id)?.name || j.client || "Walk-in"
      : j.client || "Walk-in";
    if (!byClient[id]) byClient[id] = { name: displayName, revenue: 0, jobs: 0 };
    byClient[id].revenue += jobRevenue(j, refunds);
    byClient[id].jobs++;
  });
  const clientEntries = Object.values(byClient).sort((a, b) => b.revenue - a.revenue).slice(0, 5);

  // Jobs per week (last 8 weeks)
  const weekBuckets: Record<string, number> = {};
  for (let i = 0; i < 8; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i * 7);
    const key = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    weekBuckets[key] = 0;
  }
  rangeJobs.forEach((j) => {
    try {
      // Prefer job_date so the chart reflects when work was performed,
      // not when the row was inserted into the table.
      const d = new Date(j.job_date || j.created_at);
      const weeksAgo = Math.floor((now.getTime() - d.getTime()) / (7 * 24 * 60 * 60 * 1000));
      if (weeksAgo >= 0 && weeksAgo < 8) {
        const wd = new Date(now);
        wd.setDate(wd.getDate() - weeksAgo * 7);
        const key = wd.toLocaleDateString("en-US", { month: "short", day: "numeric" });
        if (weekBuckets[key] !== undefined) weekBuckets[key]++;
      }
    } catch { /* */ }
  });
  const weekData = Object.entries(weekBuckets).reverse();
  const maxWeekJobs = Math.max(1, ...Object.values(weekBuckets));

  // Rating
  const avgRating = reviews.length ? (reviews.reduce((s, r) => s + (r.rating || 0), 0) / reviews.length).toFixed(1) : "—";

  const border = darkMode ? "#1e1e2e" : "#eee";

  /* ── Print Profit & Loss statement ───────────────────────────────── */
  const periodLabel = (() => {
    if (range === "week") return "Last 7 Days";
    if (range === "month") return "Month to Date";
    if (range === "quarter") return "Last 90 Days";
    if (range === "year") return "Last 12 Months";
    return "All Time";
  })();

  const printPL = async () => {
    setPrinting(true);
    try {
      // Fetch mileage from the DB (not in store — each user fetches their own
      // on demand). For org-wide P&L, db.get applies the org_id filter.
      let mileageRows: MileageRow[] = [];
      try {
        mileageRows = await db.get<MileageRow>("mileage");
      } catch { /* fall through with empty mileage */ }
      const periodMileage = mileageRows.filter((m) => inRange(m.trip_date));
      const totalMiles = periodMileage.reduce((s, m) => s + (m.total_miles || 0), 0);
      const IRS_RATE = 0.70;
      const mileageExpense = Math.round(totalMiles * IRS_RATE * 100) / 100;

      // Use ACTUAL materials spend from receipts when available; fall back to
      // the materials CHARGED on completed jobs (less precise but always
      // present).
      const cogsMaterials = actualMaterialsSpent > 0 ? actualMaterialsSpent : totalMaterials;
      const materialsLabel = actualMaterialsSpent > 0
        ? `Materials (actual receipts, ${periodReceipts.length})`
        : "Materials (charged to clients)";

      const totalCogs = cogsMaterials + crewCost;
      const grossProfit = completedRevenue - totalCogs;
      const grossMargin = completedRevenue > 0 ? (grossProfit / completedRevenue) * 100 : 0;
      const totalOpex = mileageExpense;
      const netProfit = grossProfit - totalOpex;
      const netMargin = completedRevenue > 0 ? (netProfit / completedRevenue) * 100 : 0;

      const fmt$ = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const sectionRow = (label: string) =>
        `<tr><td colspan="2" style="background:#f0f4f8;color:#2E75B6;font-family:Oswald,sans-serif;font-size:12px;letter-spacing:.08em;text-transform:uppercase;padding:6px 10px;border-top:2px solid #2E75B6">${label}</td></tr>`;
      const lineRow = (label: string, amount: number, indent = false) =>
        `<tr><td style="${indent ? "padding-left:24px;" : ""}padding:4px 10px">${label}</td><td style="text-align:right;padding:4px 10px;font-family:Oswald,sans-serif">${fmt$(amount)}</td></tr>`;
      const subtotalRow = (label: string, amount: number) =>
        `<tr style="font-weight:600;border-top:1px solid #ddd"><td style="padding:6px 10px">${label}</td><td style="text-align:right;padding:6px 10px;font-family:Oswald,sans-serif">${fmt$(amount)}</td></tr>`;
      const totalRow = (label: string, amount: number, color: string) =>
        `<tr style="font-weight:700;font-size:14px;border-top:2px solid ${color}"><td style="padding:8px 10px;color:${color}">${label}</td><td style="text-align:right;padding:8px 10px;font-family:Oswald,sans-serif;color:${color}">${fmt$(amount)}</td></tr>`;
      const marginRow = (label: string, pct: number) =>
        `<tr><td style="padding:4px 10px;color:#666">${label}</td><td style="text-align:right;padding:4px 10px;font-family:Oswald,sans-serif;color:#666">${pct.toFixed(1)}%</td></tr>`;

      const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
      const periodFromTo = `${rangeStart.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} – ${now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;

      const body = `
<section style="margin-bottom:18px">
  <h2>Profit &amp; Loss Statement</h2>
  <div style="font-size:12px;color:#666;margin-bottom:14px">
    Period: <b>${periodLabel}</b> &nbsp;·&nbsp; ${periodFromTo}
  </div>
  <table style="border-collapse:collapse;font-size:13px">
    ${sectionRow("Revenue")}
    ${lineRow("Service Income (paid jobs)", paidRevenue, true)}
    ${lineRow("Outstanding Invoices", outstandingInvoices, true)}
    ${lineRow("Completed (not yet invoiced)", completedRevenue - paidRevenue - outstandingInvoices, true)}
    ${subtotalRow("Total Revenue", completedRevenue)}
    ${sectionRow("Cost of Goods Sold")}
    ${lineRow(materialsLabel, cogsMaterials, true)}
    ${lineRow(`Direct Labor (crew pay, ${rangeEntries.length} entries)`, crewCost, true)}
    ${crewCostOwed > 0 && crewCostPaid > 0 ? lineRow(`&nbsp;&nbsp;&nbsp;&nbsp;↳ Already paid out`, crewCostPaid, true) : ""}
    ${crewCostOwed > 0 ? lineRow(`&nbsp;&nbsp;&nbsp;&nbsp;↳ Owed in next pay run`, crewCostOwed, true) : ""}
    ${subtotalRow("Total COGS", totalCogs)}
    ${totalRow("Gross Profit", grossProfit, "#2E75B6")}
    ${marginRow("Gross Margin", grossMargin)}
    ${sectionRow("Operating Expenses")}
    ${lineRow(`Mileage (${totalMiles.toFixed(1)} mi × $${IRS_RATE.toFixed(2)})`, mileageExpense, true)}
    ${subtotalRow("Total Operating Expenses", totalOpex)}
    ${totalRow("Net Profit", netProfit, netProfit >= 0 ? "#00cc66" : "#C00000")}
    ${marginRow("Net Margin", netMargin)}
  </table>
</section>

<section style="margin-top:18px">
  <h3>Job Activity Summary</h3>
  <table style="font-size:12px">
    <tr><td>Jobs in period</td><td style="text-align:right;font-family:Oswald,sans-serif">${rangeJobs.length}</td></tr>
    <tr><td>Jobs completed</td><td style="text-align:right;font-family:Oswald,sans-serif">${completed.length}</td></tr>
    <tr><td>Jobs paid</td><td style="text-align:right;font-family:Oswald,sans-serif">${paid.length}</td></tr>
    <tr><td>Average job size</td><td style="text-align:right;font-family:Oswald,sans-serif">${fmt$(avgJobSize)}</td></tr>
    <tr><td>Close rate</td><td style="text-align:right;font-family:Oswald,sans-serif">${closeRate}%</td></tr>
  </table>
</section>

<div style="margin-top:24px;padding-top:12px;border-top:1px solid #ddd;font-size:11px;color:#888">
  Generated ${today}. Cash-basis: revenue is from jobs marked complete/invoiced/paid in the period; direct labor reflects ALL crew hours logged in the period (including hours on jobs not yet finished). ${actualMaterialsSpent > 0 ? "Material costs reflect actual receipt data for the period." : "Material costs reflect amounts charged to clients (no receipt data for this period)."} Mileage at the IRS standard rate of $${IRS_RATE.toFixed(2)}/mi.${crewCostOnActive > 0 ? ` Of $${fmt$(crewCost).slice(1)} total labor, $${fmt$(crewCostOnActive).slice(1)} is on still-active jobs.` : ""}
</div>
`;

      const html = wrapPrint(
        {
          orgName: org?.name || "",
          orgPhone: org?.phone,
          orgEmail: org?.email,
          orgAddress: org?.address,
          orgLicense: org?.license_num,
          orgLogo: org?.logo_url,
          accent: org?.brand_color,
          accent2: org?.brand_color_2,
          docTitle: "Profit & Loss",
          docNumber: `P&L-${range.toUpperCase()}`,
          docDate: today,
          docSubtitle: periodLabel,
        },
        body,
      );
      if (!openPrint(html)) {
        useStore.getState().showToast("Allow popups to print P&L", "error");
      }
    } finally {
      setPrinting(false);
    }
  };

  const statCard = (label: string, value: string | number, color: string, sub?: string) => (
    <div className="cd statusstrip" style={{ textAlign: "center", padding: 12, ["--c" as any]: color }}>
      <div className="sl">{label}</div>
      <div style={{ fontSize: 24, fontFamily: "Oswald", fontWeight: 700, color, marginTop: 4 }}>{value}</div>
      {sub && <div className="dim" style={{ fontSize: 14, marginTop: 2 }}>{sub}</div>}
    </div>
  );

  return (
    <div className="fi">
      {/* Header — Financials is rendered inside the Ops tabs, so the
          old "← Dashboard" back button is redundant and removed. Inside Ops
          (embedded) the back header already names it: just Print P&L. */}
      {(() => {
        const printBtn = (
        <button
          className="bo"
          onClick={printPL}
          disabled={printing}
          style={{
            fontSize: 14,
            padding: "5px 12px",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            opacity: printing ? 0.6 : 1,
          }}
          title="Print Profit & Loss statement for the selected period"
        >
          <Icon name="print" size={14} />
          {printing ? "Building..." : "Print P&L"}
        </button>
        );
        return embedded
          ? <div className="row mb" style={{ justifyContent: "flex-end", alignItems: "center" }}>{printBtn}</div>
          : <TopBar title="Financials" icon="trending" color="#10b981" right={printBtn} />;
      })()}

      {canExport && (
        <button className="bo mb" onClick={() => setQbOpen(true)} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14, padding: "6px 12px" }}>
          <Icon name="download" size={14} /> {t("qb.open")}
        </button>
      )}
      {qbOpen && <QuickBooksExportSheet onClose={() => setQbOpen(false)} />}

      {/* The month in one plain sentence */}
      <div className="cd mb" style={{ padding: 14, fontSize: 16, lineHeight: 1.45, fontWeight: 500 }}>
        {headline}
      </div>

      {/* Range selector — mock period pills */}
      <div style={{ display: "flex", gap: 6, marginBottom: 13 }}>
        {([
          { key: "week" as Range, label: "Week" },
          { key: "month" as Range, label: "Month" },
          { key: "quarter" as Range, label: "Quarter" },
          { key: "year" as Range, label: "Year" },
          { key: "all" as Range, label: "All" },
        ]).map((r) => {
          const on = range === r.key;
          return (
            <button
              key={r.key}
              onClick={() => setRange(r.key)}
              style={{
                flex: 1, textAlign: "center", fontSize: 11, fontWeight: 600, padding: 7, borderRadius: 9, fontFamily: "Oswald",
                background: on ? "var(--color-primary)" : "var(--color-card-dark-3)",
                border: `1px solid ${on ? "var(--color-primary)" : "var(--color-border-dark-2)"}`,
                color: on ? "#fff" : "var(--color-dim)",
              }}
            >
              {r.label}
            </button>
          );
        })}
      </div>

      {/* P&L stat cards (mock: Revenue / Crew cost / Net profit / Margin) */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 9, marginBottom: 13 }}>
        {statCard("Revenue", `$${completedRevenue.toLocaleString()}`, "var(--color-success)", `${completed.length} jobs`)}
        {statCard("Crew cost", `$${Math.round(crewCost).toLocaleString()}`, "var(--color-accent-red)", `${rangeEntries.length} entries`)}
        {statCard("Net profit", `$${Math.round(profit).toLocaleString()}`, profit >= 0 ? "var(--color-success)" : "var(--color-accent-red)", "after materials")}
        {statCard("Margin", `${completedRevenue > 0 ? Math.round((profit / completedRevenue) * 100) : 0}%`, "var(--color-primary)", "of revenue")}
      </div>

      {/* Pipeline by status — stacked bar + legend (mock centerpiece) */}
      {(() => {
        const PIPE = [
          { key: "quoted", label: "Quoted", color: "#ff5b5b" },
          { key: "accepted", label: "Accepted", color: "#ff8800" },
          { key: "scheduled", label: "Scheduled", color: "#ffcc00" },
          { key: "active", label: "Active", color: "#00cc66" },
          { key: "complete", label: "Complete", color: "#2e8bff" },
          { key: "invoiced", label: "Invoiced", color: "#7b54f0" },
          { key: "paid", label: "Paid", color: "#9d4edd" },
        ];
        const data = PIPE.map((p) => ({ ...p, total: rangeJobs.filter((j) => j.status === p.key).reduce((s, j) => s + (j.total || 0), 0) })).filter((p) => p.total > 0);
        const total = data.reduce((s, p) => s + p.total, 0);
        if (total === 0) return null;
        return (
          <div className="cd mb" style={{ padding: 14 }}>
            <h4 style={{ fontSize: 15, color: "var(--color-primary)", marginBottom: 10, display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon name="layers" size={15} color="var(--color-primary)" /> Pipeline by status
            </h4>
            <div style={{ display: "flex", height: 16, borderRadius: 8, overflow: "hidden", marginBottom: 10 }}>
              {data.map((p) => (
                <div key={p.key} title={`${p.label}: $${p.total.toLocaleString()}`} style={{ width: `${(p.total / total) * 100}%`, background: p.color }} />
              ))}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 14px" }}>
              {data.map((p) => (
                <div key={p.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, minWidth: 108 }}>
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: p.color }} />
                  {p.label}
                  <span style={{ marginLeft: "auto", fontFamily: "Oswald", fontWeight: 600, color: "var(--color-dim)" }}>${p.total.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Funnel + Profit */}
      <div className="g2 mb">
        <div className="cd" style={{ padding: 14 }}>
          <h4 style={{ fontSize: 15, color: "var(--color-primary)", marginBottom: 10 }}>Quote Funnel</h4>
          {(() => {
            // Bars are scaled to the largest stage so the visual is a true
            // funnel. Lead is hidden when zero so a contractor with no
            // online lead form doesn't see an empty bar.
            const stages = [
              { label: "Leads", count: leads.length, color: "#888", show: leads.length > 0 },
              { label: "Quoted", count: issuedQuotes.length, color: "#aaa", show: true },
              { label: "Accepted", count: accepted.length, color: "var(--color-primary)", show: true },
              { label: "Completed", count: completed.length, color: "var(--color-warning)", show: true },
              { label: "Paid", count: paid.length, color: "var(--color-success)", show: true },
            ].filter((s) => s.show);
            const maxStage = Math.max(1, ...stages.map((s) => s.count));
            return stages.map((s) => (
              <div key={s.label} style={{ marginBottom: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, marginBottom: 2 }}>
                  <span>{s.label}</span>
                  <span style={{ fontFamily: "Oswald", color: s.color }}>{s.count}</span>
                </div>
                <div style={{ height: 6, borderRadius: 3, background: border }}>
                  <div style={{ height: "100%", borderRadius: 3, background: s.color, width: `${(s.count / maxStage) * 100}%`, transition: "width .3s" }} />
                </div>
              </div>
            ));
          })()}
          <div className="dim" style={{ fontSize: 14, marginTop: 6 }}>
            Close rate: <b>{closeRate}%</b>
            <span style={{ marginLeft: 6, fontSize: 13 }}>(of {issuedQuotes.length} quotes sent)</span>
          </div>
        </div>

        <div className="cd" style={{ padding: 14 }}>
          <h4 style={{ fontSize: 15, color: "var(--color-success)", marginBottom: 10 }}>Profit Breakdown</h4>
          <div style={{ fontSize: 15, lineHeight: 2 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Revenue (jobs completed)</span>
              <span style={{ fontFamily: "Oswald", color: "var(--color-success)" }}>${completedRevenue.toLocaleString()}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="dim">&nbsp;&nbsp;Labor charged</span>
              <span style={{ fontFamily: "Oswald", color: "var(--color-primary)" }}>${totalLaborCharged.toLocaleString()}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="dim">&nbsp;&nbsp;Materials charged</span>
              <span style={{ fontFamily: "Oswald", color: "var(--color-warning)" }}>${totalMaterials.toLocaleString()}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: `1px solid ${border}`, paddingTop: 4, marginTop: 4 }}>
              <span className="dim">
                {actualMaterialsSpent > 0 ? `Materials (actual, ${periodReceipts.length} receipts)` : "Materials (charged proxy)"}
              </span>
              <span style={{ fontFamily: "Oswald", color: "var(--color-accent-red)" }}>-${materialsForProfit.toLocaleString()}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="dim">Crew pay (on completed jobs)</span>
              <span style={{ fontFamily: "Oswald", color: "var(--color-accent-red)" }}>-${crewCostOnCompleted.toLocaleString()}</span>
            </div>
            {crewCostOnActive > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", paddingLeft: 12, fontSize: 13 }}>
                <span className="dim">↳ Plus ${crewCostOnActive.toLocaleString()} on active jobs (work-in-progress, not yet booked)</span>
              </div>
            )}
            {(crewCostPaid > 0 || crewCostOwed > 0) && (
              <div style={{ display: "flex", justifyContent: "space-between", paddingLeft: 12, fontSize: 13 }}>
                <span className="dim">↳ Of ${crewCost.toLocaleString()} total: paid ${crewCostPaid.toLocaleString()} · owed ${crewCostOwed.toLocaleString()}</span>
                <span className="dim" style={{ fontFamily: "Oswald" }}>
                  {crewCostOwed > 0 ? `${Math.round((crewCostOwed / crewCost) * 100)}% unpaid` : "all paid"}
                </span>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: `2px solid var(--color-primary)`, paddingTop: 6, marginTop: 6 }}>
              <span style={{ fontWeight: 700, fontSize: 16 }}>Net Profit</span>
              <span style={{ fontFamily: "Oswald", fontSize: 20, color: profit > 0 ? "var(--color-success)" : "var(--color-accent-red)" }}>${Math.round(profit).toLocaleString()}</span>
            </div>
          </div>
          <div className="dim" style={{ fontSize: 14, marginTop: 6 }}>
            Margin: <b>{completedRevenue > 0 ? Math.round((profit / completedRevenue) * 100) : 0}%</b>
            {actualMaterialsSpent === 0 && totalMaterials > 0 && (
              <span style={{ marginLeft: 8, color: "var(--color-warning)", fontSize: 13 }}>
                · Add receipts for true material cost
              </span>
            )}
          </div>
        </div>
      </div>

      {/* A/R Aging — outstanding invoices bucketed by age. Only shown when
          there's something to chase. Anchor is the job_date (closest proxy
          for invoice-issued; we don't track an explicit invoiced_at). */}
      {(() => {
        const invoicedAll = jobs.filter((j) => j.status === "invoiced" && !j.archived);
        if (invoicedAll.length === 0) return null;
        const today = new Date();
        const buckets = [
          { label: "Current (0-29 days)", min: 0, max: 29, color: "var(--color-success)", count: 0, total: 0 },
          { label: "30-59 days", min: 30, max: 59, color: "var(--color-warning)", count: 0, total: 0 },
          { label: "60-89 days", min: 60, max: 89, color: "#ff8800", count: 0, total: 0 },
          { label: "90+ days", min: 90, max: Infinity, color: "var(--color-accent-red)", count: 0, total: 0 },
        ];
        invoicedAll.forEach((j) => {
          let age = 0;
          try {
            const d = new Date(j.job_date || j.created_at);
            age = Math.floor((today.getTime() - d.getTime()) / (24 * 60 * 60 * 1000));
          } catch { /* age stays 0 */ }
          const bucket = buckets.find((b) => age >= b.min && age <= b.max);
          if (bucket) {
            bucket.count++;
            bucket.total += balanceDue(j);
          }
        });
        const grandTotal = buckets.reduce((s, b) => s + b.total, 0);
        const overdueTotal = buckets.slice(1).reduce((s, b) => s + b.total, 0);
        return (
          <div
            className="cd mb statusstrip"
            role="button"
            tabIndex={0}
            onClick={openUnpaidJobs}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openUnpaidJobs(); } }}
            style={{ padding: 14, cursor: "pointer", ["--c" as any]: overdueTotal > 0 ? "var(--color-warning)" : "var(--color-success)" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
              <h4 style={{ fontSize: 15, color: "var(--color-warning)", margin: 0 }}>
                A/R Aging — Outstanding Invoices
              </h4>
              <span style={{ fontFamily: "Oswald", fontSize: 16, color: "var(--color-warning)" }}>
                ${grandTotal.toLocaleString()}
              </span>
            </div>
            {buckets.map((b) => (
              <div key={b.label} style={{ marginBottom: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, marginBottom: 2 }}>
                  <span>{b.label} <span className="dim">({b.count})</span></span>
                  <span style={{ fontFamily: "Oswald", color: b.color }}>${b.total.toLocaleString()}</span>
                </div>
                <div style={{ height: 6, borderRadius: 3, background: border }}>
                  <div style={{ height: "100%", borderRadius: 3, background: b.color, width: `${grandTotal > 0 ? (b.total / grandTotal) * 100 : 0}%`, transition: "width .3s" }} />
                </div>
              </div>
            ))}
            {overdueTotal > 0 && (
              <div className="dim" style={{ fontSize: 13, marginTop: 6, color: "var(--color-warning)" }}>
                ${overdueTotal.toLocaleString()} past due — worth a follow-up.
              </div>
            )}
            <div className="dim" style={{ fontSize: 13, marginTop: 8, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              {t("fin.chaseOwed")}
              <Icon name="next" size={14} />
            </div>
          </div>
        );
      })()}

      {/* Deeper detail — folded by default so the screen stays calm. */}
      <button
        className="bo"
        onClick={toggleDetail}
        aria-expanded={showDetail}
        style={{ width: "100%", marginBottom: 12, fontSize: 14, padding: "8px 12px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
      >
        <Icon name={showDetail ? "collapse" : "expand"} size={14} />
        {showDetail ? t("fin.lessDetail") : t("fin.moreDetail")}
      </button>

      {showDetail && (<>

      {/* Jobs per week chart */}
      <div className="cd mb" style={{ padding: 14 }}>
        <h4 style={{ fontSize: 15, color: "var(--color-primary)", marginBottom: 10 }}>Jobs Per Week</h4>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 80 }}>
          {weekData.map(([label, count]) => (
            <div key={label} style={{ flex: 1, textAlign: "center" }}>
              <div style={{
                height: `${Math.max(4, (count / maxWeekJobs) * 60)}px`,
                background: "var(--color-primary)", borderRadius: "4px 4px 0 0",
                margin: "0 auto", width: "80%", transition: "height .3s",
              }} />
              <div style={{ fontSize: 12, color: "var(--color-primary)", fontFamily: "Oswald", marginTop: 2 }}>{count}</div>
              <div className="dim" style={{ fontSize: 10, marginTop: 1 }}>{label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Revenue by trade */}
      <div className="cd mb" style={{ padding: 14 }}>
        <h4 style={{ fontSize: 15, color: "var(--color-warning)", marginBottom: 10 }}>Revenue by Trade</h4>
        {tradeEntries.length === 0 ? (
          <p className="dim" style={{ fontSize: 14 }}>No completed jobs yet</p>
        ) : (
          tradeEntries.map(([trade, data]) => (
            <div key={trade} style={{ marginBottom: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, marginBottom: 2 }}>
                <span>{trade} ({data.jobs})</span>
                <span style={{ fontFamily: "Oswald", color: "var(--color-warning)" }}>${data.revenue.toLocaleString()}</span>
              </div>
              <div style={{ height: 8, borderRadius: 4, background: border }}>
                <div style={{ height: "100%", borderRadius: 4, background: "var(--color-warning)", width: `${(data.revenue / maxTradeRevenue) * 100}%` }} />
              </div>
            </div>
          ))
        )}
      </div>

      {/* Team performance + Top clients */}
      <div className="g2 mb">
        <div className="cd" style={{ padding: 14 }}>
          <h4 style={{ fontSize: 15, color: "var(--color-highlight)", marginBottom: 8 }}>Team Performance</h4>
          {techEntries.length === 0 ? (
            <p className="dim" style={{ fontSize: 14 }}>No time logged</p>
          ) : (
            techEntries.map(([name, data]) => (
              <div key={name} className="sep" style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>{name}</span>
                <span>
                  <span style={{ fontFamily: "Oswald", color: "var(--color-primary)" }}>{formatHours(data.hours)}</span>
                  <span className="dim" style={{ marginLeft: 6 }}>${data.pay.toFixed(0)}</span>
                </span>
              </div>
            ))
          )}
        </div>

        <div className="cd" style={{ padding: 14 }}>
          <h4 style={{ fontSize: 15, color: "var(--color-success)", marginBottom: 8 }}>Top Clients</h4>
          {clientEntries.length === 0 ? (
            <p className="dim" style={{ fontSize: 14 }}>No completed jobs</p>
          ) : (
            clientEntries.map((c) => (
              <div key={c.name + c.jobs} className="sep" style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                <span>{c.name} ({c.jobs})</span>
                <span style={{ fontFamily: "Oswald", color: "var(--color-success)" }}>${c.revenue.toLocaleString()}</span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Quick stats */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(100px, 1fr))", gap: 8 }}>
        {statCard("Total Customers", customers.length, "var(--color-primary)")}
        {statCard("Avg Rating", avgRating, "var(--color-highlight)", `${reviews.length} reviews`)}
        {statCard("Quote Value", `$${totalQuoteValue.toLocaleString()}`, "#888", "all quotes")}
      </div>
      </>)}
    </div>
  );
}
