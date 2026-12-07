"use client";
import { leadDraftTotal } from "@/lib/lead-draft-info";
import { noticesFor, sendScheduleNotices } from "@/lib/schedule-notify-client";
import { apiFetch, getStatusLink } from "@/lib/api";
import { savedCardLabel } from "@/lib/payments/saved-card";
import { markQuoteSent, sentAgo } from "@/lib/quote-send";
import { balanceOf, isPaidUp, invoiceText as buildInvoiceText } from "@/lib/job-send";
import { useState, useRef, useEffect, useMemo } from "react";
import { useStore } from "@/lib/store";
import { db } from "@/lib/supabase";
import { signReceiptPaths, isPrivatePath } from "@/lib/receipt-storage";
import { exportJobReport } from "@/lib/export-job-report";
import { QRCodeSVG } from "qrcode.react";
import type { Customer, Job, Room } from "@/lib/types";
import StatusSheet, { statusLabel } from "../StatusSheet";
import PrintSheet from "../PrintSheet";
import { openJobQuotePdf } from "@/lib/quote-pdf";
import { statusColor } from "@/lib/status";
import { t } from "@/lib/i18n";
import { entriesForJob, isOldestAtAddress, payRunDeletedEntries, receiptsForJob, recoverDeletedHours } from "@/lib/job-entries";
import { transitionJob, shouldPromptReview } from "@/lib/job-transition";
import { Icon } from "../Icon";
import TopBar from "@/components/TopBar";
import HeldLeads from "@/components/HeldLeads";
import { pickReceiptPhotos } from "@/lib/image";
import CameraModal from "../CameraModal";
import ReceiptItemsSheet from "../ReceiptItemsSheet";
import { storedItems } from "@/lib/receipt-lines";
import ReceiptScanSheet from "../ReceiptScanSheet";
import PropertySearch from "../PropertySearch";
import ReviewRequestModal from "../ReviewRequestModal";
import RecordApprovalSheet from "../RecordApprovalSheet";
import SmsNotifyButtons from "../SmsNotifyButtons";
import JobPhotos from "../JobPhotos";
import TextsCard from "../TextsCard";
import { wrapPrint, openPrint } from "@/lib/print-template";
import { formatHours } from "@/lib/dates";
import { haversineMiles, ROAD_FACTOR, geocodeAddress, driveMinutes, cityContext } from "@/lib/geo";
import { residentOnJob } from "@/lib/resident";
import { jobMargin } from "@/lib/job-margin";
import JobMarginBars from "@/components/JobMargin";
import ChangeOrders from "@/components/ChangeOrders";
import { coAmountText, coSum, readChangeOrders, type ChangeOrder } from "@/lib/change-orders";
import { buildJobTimeline } from "@/lib/job-timeline";
import JobTimeline from "../JobTimeline";
import { nextCustomerSmsConsent, residentSmsConsentOf, residentTextConsent } from "@/lib/sms-consent";
import { isPropertyManager, type MessagePick } from "@/lib/sms-recipient";
import {
  CADENCES,
  CADENCE_LABELS,
  DAY_OF_WEEK_LABELS,
  computeNextFire,
  formatNextFire,
  type Cadence,
} from "@/lib/recurring";
import { stripAiHrsFromBlob } from "@/lib/ai-hours";
import { useBackLayer } from "@/lib/back-layer";
import { useNavLayout } from "@/lib/nav-layout";
import { enqueueWoToggle, flushWoQueue } from "@/lib/wo-queue";
import { crewNow } from "@/lib/dispatch-week";
import { liveFixLabel } from "../LocationSharingNote";
import { peekNavIntent, clearNavIntent } from "@/lib/nav-intent";
import { readBlob, woKey } from "@/lib/job-blob";
import { jobSummary, summaryLine, summaryEditDelta, invoiceWorkLine } from "@/lib/job-summary";
import { tierPriceLine, sendTierChoices, sentTierValue, visibleTiers, type SendTierKey } from "@/lib/tiers";
import { sendRowPatch, jobMoney } from "@/lib/quote-totals";
import { patchBlob, removePhoto } from "@/lib/job-write-client";
import { readDiscount, readSentTier, flatPricingFor } from "@/lib/quote-blob";
import SendSheet, { tierSendOptions, type SendRecipient, type SendTierOption } from "../SendSheet";
import { cardsOnline, stripeExtras } from "@/lib/card-processor";
import DejavooPayments from "../DejavooPayments";

/** A send-menu recipient plus who they are (only the client counts as "sent"). */
type StripRecipient = SendRecipient & { pick: MessagePick };

/* ── Closest-tech dispatch hint ─────────────────────────────────────
   Under the Requested-tech picker: ranks the crew by distance from
   where they are now — their live location (sent while on the clock
   with the app open) when it's newer, else their LAST GPS STAMP TODAY
   (dispatch-week crewNow, same as Dispatch) — to this job's address,
   with a rough drive ETA. Renders nothing when there's no address, no
   location today, or geocoding fails — a hint, never a blocker. */
function ClosestTechHint({ job }: { job: Job }) {
  const profiles = useStore((s) => s.profiles);
  const timeEntries = useStore((s) => s.timeEntries);
  const crewLocations = useStore((s) => s.crewLocations);
  const org = useStore((s) => s.org);
  const [rows, setRows] = useState<{ name: string; miles: number; asOf: string }[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    if (!job.property) return;
    (async () => {
      const dest = await geocodeAddress(job.property, cityContext(org?.address));
      if (!dest || cancelled) return;
      const out: { name: string; miles: number; asOf: string }[] = [];
      for (const c of crewNow({ crew: profiles, timeEntries, schedule: [], jobs: [], locations: crewLocations })) {
        if (!c.fix) continue;
        out.push({
          name: c.name,
          miles: Math.round(haversineMiles(c.fix.lat, c.fix.lng, dest.lat, dest.lng) * ROAD_FACTOR * 10) / 10,
          asOf: c.fix.kind === "live"
            ? liveFixLabel(c.fix.ageMin ?? 0, c.fix.time)
            : c.fix.time ? `${t("loc.asOf")} ${c.fix.time}` : "",
        });
      }
      out.sort((a, b) => a.miles - b.miles);
      if (!cancelled && out.length) setRows(out.slice(0, 3));
    })();
    return () => { cancelled = true; };
  }, [job.id, job.property, profiles, timeEntries, crewLocations, org?.address]);

  if (!rows) return null;
  return (
    <div className="dim" style={{ fontSize: 12, padding: "2px 0 6px", lineHeight: 1.5 }}>
      <Icon name="navigation" size={11} color="#8cc0ff" />{" "}
      {rows.map((r, i) => (
        <span key={r.name}>
          {i > 0 && " · "}
          <b style={{ color: i === 0 ? "#8cc0ff" : undefined, fontWeight: i === 0 ? 600 : 400 }}>
            {r.name.split(" ")[0]} ~{r.miles} mi (~{driveMinutes(r.miles)} min)
          </b>
          {r.asOf ? ` ${r.asOf}` : ""}
        </span>
      ))}
    </div>
  );
}

/* ── Nav intent (Home → a filtered Jobs list, or one job) ──────────
   Dashboard tiles leave a lib/nav-intent note and switch to Jobs; a stale
   (>15s) or malformed intent is ignored. Consumed once on mount. The fields
   are still validated below — the note is untyped storage. */
type QuickKey = "lead" | "toSend" | "waiting" | "toInvoice" | "unpaid";
const QUICK: QuickKey[] = ["lead", "toSend", "waiting", "toInvoice", "unpaid"];
type JobTab = "active" | "billing" | "paid" | "archive";
const JOB_TABS: JobTab[] = ["active", "billing", "paid", "archive"];
// Same predicates as the Dashboard's Needs-attention counts, so a tile's
// number always equals the filtered list it opens.
const quickMatch = (j: Job, k: QuickKey): boolean => {
  if (j.archived) return false;
  switch (k) {
    case "lead":      return j.status === "lead";
    case "toSend":    return j.status === "quoted" && !j.quote_sent_at;
    case "waiting":   return j.status === "quoted" && !!j.quote_sent_at;
    case "toInvoice": return j.status === "complete";
    case "unpaid":    return j.status === "invoiced";
  }
};

interface Props {
  setPage: (p: string) => void;
  onEditJob?: (jobId: string) => void;
  onScheduleJob?: (jobName: string, jobId?: string) => void;
  /** Open straight to this job's detail screen (notification deep-link).
   *  Seeds detail state on mount; clearInitialDetail resets the parent so a
   *  later plain nav to Jobs lands on the list. */
  initialDetailJobId?: string | null;
  clearInitialDetail?: () => void;
  /** Open an Operations area (e.g. "billing" to connect Stripe). */
  openOps?: (tab?: string) => void;
  /** Open a conversation on the Texts screen (the job's Texts section). */
  openTexts?: (target: { phone: string; onJob?: string }) => void;
}

export default function Jobs({ setPage, onEditJob, onScheduleJob, initialDetailJobId, clearInitialDetail, openOps, openTexts }: Props) {
  const user = useStore((s) => s.user)!;
  const org = useStore((s) => s.org);
  const profiles = useStore((s) => s.profiles);
  const jobs = useStore((s) => s.jobs);
  const receipts = useStore((s) => s.receipts);
  const timeEntries = useStore((s) => s.timeEntries);
  const payHistory = useStore((s) => s.payHistory);
  const reviewRequests = useStore((s) => s.reviewRequests);
  const customers = useStore((s) => s.customers);
  const equipment = useStore((s) => s.equipment);
  const flipProjects = useStore((s) => s.flipProjects);
  const loadAll = useStore((s) => s.loadAll);
  const darkMode = useStore((s) => s.darkMode);
  const navBottom = useNavLayout().layout === "bottom";
  // Every table has loaded at least once (or jobs themselves are in) — until
  // then an empty list is "not loaded yet", never "all done here" / "no jobs".
  const storeLoading = useStore((s) => s.loading);
  const fullSyncAt = useStore((s) => s.fullSyncAt);
  const dataReady = !storeLoading && (fullSyncAt !== null || jobs.length > 0);
  // Owner/manager — money actions (record payment / approval) are their APIs.
  const isAdmin = user.role === "owner" || user.role === "manager";
  // Inline dark tokens are fixed values — the Properties value-pills sit on a
  // white .section card in light mode, so flip their fill/border or the
  // inherited (dark) text renders black-on-black.
  const pillBg = darkMode ? "var(--color-card-dark-2)" : "var(--color-light-bg)";
  const pillBorder = darkMode ? "var(--color-border-dark-2)" : "var(--color-border-light)";

  // `rooms` blob writes on this screen go through lib/job-write-client
  // patchBlob: instant on-screen update, ONE per-job queue shared with Work
  // mode, merged onto the server's current blob (two quick taps can't clobber
  // each other — the checked-items-un-checking bug — and a stale screen copy
  // can't erase what the server set).
  const woStableKey = woKey;

  // ── Historical labor reconstruction ────────────────────────────────
  // Pre-c99d286, Payroll did `db.del("time_entries", id)` instead of
  // patching paid_at, so any job paid out before that fix has its
  // time_entries physically gone from Supabase — and Jobs' "actual
  // hours" stat went blank for those jobs.
  //
  // pay_history.details (JSON) preserved per-job hours per pay run, so
  // we can recover the totals (not the individual sessions). Build a
  // {job → {userKey → {hrs, cost}}} map from pay_history once per
  // payHistory change so each getJobLabor call is O(users-on-job).
  //
  // De-dup vs live time_entries: post-fix payruns DO leave time_entries
  // (with paid_at set), so for those (user, job) pairs we'd otherwise
  // double-count. We only "recover" the gap — max(0, historical -
  // live_paid) — so post-fix runs contribute zero recovery and pre-fix
  // runs contribute the full deleted amount.
  const userKey = (uid: string | undefined, name: string | undefined) =>
    (uid && uid.length > 0) ? uid : (name ? `name:${name}` : "unknown");

  const historicalByJobByUser = useMemo(() => {
    const out: Record<string, Record<string, { name: string; hrs: number; cost: number }>> = {};
    for (const ph of payHistory) {
      // Only pay runs that deleted their entries (before the fix) — a later
      // run kept its rows, so they already show, edits included.
      if (!payRunDeletedEntries(ph)) continue;
      let details: { jobs?: { job?: string; hrs?: number; amount?: number }[] } = {};
      try { details = ph.details ? JSON.parse(ph.details) : {}; } catch { /* */ }
      if (!details.jobs) continue;
      const uid = userKey(ph.user_id, ph.name);
      for (const dj of details.jobs) {
        if (!dj.job) continue;
        if (!out[dj.job]) out[dj.job] = {};
        if (!out[dj.job][uid]) out[dj.job][uid] = { name: ph.name || "Unknown", hrs: 0, cost: 0 };
        out[dj.job][uid].hrs += dj.hrs || 0;
        out[dj.job][uid].cost += dj.amount || 0;
      }
    }
    return out;
  }, [payHistory]);

  // Aggregate actual labor logged for a job — sums time_entries that match
  // the job AND adds back any deleted-but-paid hours recovered from
  // pay_history. Used in the Hours card and the Time Logged breakdown so
  // quotes can be compared to reality and the AI can learn.
  //
  // Disambiguation when two jobs share an address (Bernard hit this on a
  // 1436 N Piet callback): time_entries.job_id (added 2026-04) is the
  // authoritative key. For entries that have it, only the matching job
  // gets credit. Legacy entries (no job_id, pre-migration) fall back to
  // address-match — but we only attribute them to the OLDEST job at that
  // address so a second job at the same property starts clean instead of
  // inheriting the prior job's history.
  // Quoted vs actual so far (lib/job-margin): the bars on an active job's
  // card and on the job screen. `recovered` = paid hours an old pay run deleted.
  const payRates = new Map(profiles.map((p) => [p.id, p.rate || 0]));
  const marginOf = (j: Job, recovered?: { hrs: number; cost: number }) => jobMargin({
    job: j, entries: entriesForJob(j, jobs, timeEntries), receipts: receiptsForJob(j, receipts),
    rates: payRates, recovered, now: Date.now(),
  });

  const getJobLabor = (thisJob: Job) => {
    const jobProp = thisJob.property;
    const isOldest = isOldestAtAddress(thisJob, jobs);
    // job_id, else (legacy row) only the oldest job at the address — lib/job-entries.
    const entries = entriesForJob(thisJob, jobs, timeEntries).filter((e) => (e.hours || 0) > 0);
    const loggedHrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
    const loggedCost = entries.reduce((s, e) => s + (e.amount || 0), 0);

    // Live-paid totals per user (post-fix payruns where rows are kept).
    // These are already in `loggedHrs` — we use them only to compute the
    // gap, NOT to add again.
    const livePaidByUser: Record<string, typeof entries> = {};
    for (const e of entries) {
      if (!e.paid_at) continue;
      const k = userKey(e.user_id, e.user_name);
      (livePaidByUser[k] ||= []).push(e);
    }

    // Recover the gap per user — historical (from pay_history) minus
    // live-paid (already in entries). Anything pre-fix shows up here
    // because livePaidByUser[uid] is 0 for those users on this job.
    // pay_history.details is keyed by address (no job_id), so apply the
    // same oldest-at-address rule used for legacy time_entries above —
    // a second job at the same property doesn't inherit the prior job's
    // recovered hours.
    const histForJob = isOldest ? (historicalByJobByUser[jobProp] || {}) : {};
    const recoveredByUser: Record<string, { name: string; hrs: number; cost: number }> = {};
    let recoveredHrs = 0;
    let recoveredCost = 0;
    for (const [uid, h] of Object.entries(histForJob)) {
      const { hrs: gapHrs, cost: gapCost } = recoverDeletedHours(h, livePaidByUser[uid] || []);
      if (gapHrs > 0 || gapCost > 0) {
        recoveredByUser[uid] = { name: h.name, hrs: gapHrs, cost: gapCost };
        recoveredHrs += gapHrs;
        recoveredCost += gapCost;
      }
    }

    // Per-employee rollup — combine live entries and recovered hours.
    const byPerson: Record<string, { name: string; hrs: number; cost: number; rate: number }> = {};
    for (const e of entries) {
      const id = userKey(e.user_id, e.user_name);
      if (!byPerson[id]) {
        const p = profiles.find((x) => x.id === e.user_id);
        byPerson[id] = { name: e.user_name || p?.name || "Unknown", hrs: 0, cost: 0, rate: p?.rate || 0 };
      }
      byPerson[id].hrs += e.hours || 0;
      byPerson[id].cost += e.amount || 0;
    }
    for (const [uid, r] of Object.entries(recoveredByUser)) {
      if (!byPerson[uid]) {
        const p = uid.startsWith("name:") ? null : profiles.find((x) => x.id === uid);
        byPerson[uid] = { name: r.name, hrs: 0, cost: 0, rate: p?.rate || 0 };
      }
      byPerson[uid].hrs += r.hrs;
      byPerson[uid].cost += r.cost;
    }

    return {
      totalHrs: loggedHrs + recoveredHrs,
      totalCost: loggedCost + recoveredCost,
      loggedHrs,
      loggedCost,
      recoveredHrs,
      recoveredCost,
      byPerson: Object.values(byPerson),
      entries,
    };
  };

  // Home deep link (read once). A quick filter picks its tab: invoice/unpaid
  // live under Billing, the rest under Active.
  const [navIntent] = useState(() => {
    const v = peekNavIntent("jobs");
    return v?.page === "jobs" ? v : null;
  });
  const navFilter: QuickKey | null =
    navIntent && typeof navIntent.filter === "string" && (QUICK as string[]).includes(navIntent.filter)
      ? (navIntent.filter as QuickKey) : null;
  const navTab: JobTab | null =
    navIntent && typeof navIntent.tab === "string" && (JOB_TABS as string[]).includes(navIntent.tab)
      ? (navIntent.tab as JobTab) : null;
  const [jobTab, setJobTab] = useState<JobTab>(() =>
    navFilter ? (navFilter === "toInvoice" || navFilter === "unpaid" ? "billing" : "active") : (navTab ?? "active"));
  const [quickFilter, setQuickFilter] = useState<QuickKey | null>(navFilter ?? null);
  // Phase 2 redesign: id of the job shown in the separate detail screen
  // (null = the Jobs list). Set by tapping a card; cleared by the Back button.
  const [detailJobId, setDetailJobId] = useState<string | null>(
    initialDetailJobId ?? (typeof navIntent?.jobId === "string" ? navIntent.jobId : null),
  );
  // Consume the deep-link target once: reset the parent so navigating back
  // to Jobs via the nav tab later opens the list, not this job again.
  useEffect(() => {
    if (initialDetailJobId) clearInitialDetail?.();
    if (navIntent) clearNavIntent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Phase 3: sub-screen opened from the detail's Work section (work order /
  // receipts). null = show the detail (or the list). Back clears it.
  const [subScreen, setSubScreen] = useState<{ id: string; kind: "workorder" | "receipts" | "timeline" } | null>(null);
  // Opened straight onto a job (bell, a Home row, Schedule's "Open job"):
  // back returns to where you came from, not to a job list you never saw.
  // That detail gets no layer of its own (the page entry IS its back step).
  const deepLinkedJobRef = useRef<string | null>(detailJobId);
  const isDeepLinkedDetail = !!detailJobId && detailJobId === deepLinkedJobRef.current;
  useEffect(() => {
    if (detailJobId !== deepLinkedJobRef.current) deepLinkedJobRef.current = null;
  }, [detailJobId]);
  const closeDetail = () => {
    if (isDeepLinkedDetail) window.history.back();
    else setDetailJobId(null);
  };
  // System back closes the sub-screen, then the detail — instead of leaving Jobs.
  useBackLayer(!!detailJobId && !isDeepLinkedDetail, () => setDetailJobId(null));
  useBackLayer(!!subScreen, () => setSubScreen(null));
  // "Send to client" SMS strip — once the (tokenized) status link is minted we
  // open an editable strip that fires a native sms: deep link, matching the
  // notify buttons. Scoped by jobId so switching jobs hides a stale draft.
  // kind "invoice": sending (Open Messages / Copy) is what marks the job
  // invoiced — not generating a PDF nobody received.
  // PM jobs with a tenant on file get `recipients` (client + tenant, each
  // with its own pre-addressed message) and a "Send to" chip row; `to` is
  // the active index. Switching recipients replaces the draft.
  // A text sent by hand ALWAYS goes from the owner's own phone (the sms:
  // link, number + message filled in), never through Twilio: the business
  // number is for Creed's automatic texts only.
  // Opens the SAME send menu as the quote editor's Send (components/SendSheet:
  // Text · Email · Copy · Share), with a chip per recipient (client / tenant).
  const [sendStrip, setSendStrip] = useState<{
    jobId: string; kind?: "invoice" | "quote"; title: string; subject: string;
    recipients: StripRecipient[];
    /** Tiered quote: send all tiers or just one (lib/tiers sendTierChoices). */
    tierOptions?: SendTierOption[]; tierStart?: string | null;
  } | null>(null);
  // Record a payment taken outside Stripe (cash/check/…). `ref` is minted
  // when the sheet opens → the server's idempotency key for this payment.
  // confirmOver: an amount above the balance was tapped once — the next tap saves.
  const [recordPay, setRecordPay] = useState<{ jobId: string; amount: string; method: "cash" | "check" | "card" | "other"; ref: string; busy?: boolean; confirmOver?: boolean; markPaid?: boolean } | null>(null);
  // Status → Paid while money is still owed: ask how before writing anything
  // (record the payment, or just mark it). Cancel leaves the status alone.
  const [paidChoice, setPaidChoice] = useState<{ jobId: string; due: number } | null>(null);
  // Bulk → Paid with jobs still owing: log each balance as one payment method.
  const [bulkPaid, setBulkPaid] = useState<{ method: "cash" | "check" | "card" | "other"; busy?: boolean } | null>(null);
  // Property typeahead query — drives both the dropdown suggestions
  // (in <PropertySearch>) and the inline filter on the visible list,
  // so the list and the typeahead stay in sync.
  const [searchQuery, setSearchQuery] = useState("");
  // Bulk status edit — "Select" in the list header enters select mode: cards
  // toggle membership instead of opening, and a sticky bar applies one status
  // to every selected job (same side effects as a single status change).
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  // The manual status picker sheet: for the open job, or for the bulk bar.
  const [statusSheet, setStatusSheet] = useState<"job" | "bulk" | null>(null);
  // The job view's Print button: quote PDF or invoice.
  const [printSheet, setPrintSheet] = useState(false);
  // Job summary edit sheet (owner / manager): the card line + the paragraph.
  const [summarySheet, setSummarySheet] = useState<{ jobId: string; short: string; long: string; busy?: boolean } | null>(null);
  const toggleSelected = (id: string) =>
    setSelectedIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  // Drives the review-request modal. Set to a job when status transitions
  // to "complete" or "paid" AND the job hasn't had a review request yet.
  const [reviewJob, setReviewJob] = useState<Job | null>(null);
  // Record an approval for a homeowner who said yes offline (in person / phone / paper).
  const [approvalJob, setApprovalJob] = useState<Job | null>(null);
  // Add-receipt sheet (same scan → review → save flow as Work mode).
  const [receiptSheet, setReceiptSheet] = useState<{ jobId: string; files?: File[] } | null>(null);
  // "Take photo" for a receipt opens the in-app camera (rear lens, HD), the
  // same one Work mode's Scan receipt uses. The phone's own camera app, which
  // this used to hand off to, opens on the selfie lens on Samsung phones and
  // ignores the request for the rear one. Upload still uses the native picker.
  const [receiptCam, setReceiptCam] = useState<string | null>(null);
  const [signedReceipts, setSignedReceipts] = useState<Record<string, string>>({});
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  // The saved receipt whose item list is open (ReceiptItemsSheet).
  const [receiptOpen, setReceiptOpen] = useState<string | null>(null);

  // Sign private-bucket receipt photos for display (legacy public URLs pass
  // through unchanged). Only signs paths not already cached, so the 15s store
  // refresh doesn't re-hit the endpoint.
  useEffect(() => {
    const need = receipts
      .filter((r) => isPrivatePath(r.photo_url) && !signedReceipts[r.photo_url])
      .map((r) => r.photo_url);
    if (need.length === 0) return;
    let cancelled = false;
    signReceiptPaths(need).then((map) => {
      if (!cancelled) setSignedReceipts((prev) => ({ ...prev, ...map }));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipts]);
  // startPaid = the job's amount_paid when the QR opened; a rise means the
  // customer paid, so the overlay flips to "Payment received".
  const [payQR, setPayQR] = useState<{ url: string; jobId: string; amount: number; startPaid: number } | null>(null);
  // While the QR is up, refresh faster than the 15s store poll so the
  // payment shows up within a few seconds of the customer paying.
  const payQRJobId = payQR?.jobId;
  useEffect(() => {
    if (!payQRJobId) return;
    const timer = setInterval(() => { void loadAll(); }, 8000);
    return () => clearInterval(timer);
  }, [payQRJobId, loadAll]);
  const [connectingStripe, setConnectingStripe] = useState(false);


  // Modal state for "Make recurring" from a job's expanded row. Holds the
  // source job so the modal can show context (address / client) and copy
  // its rooms blob into the new recurring_jobs row.
  const [recurringFrom, setRecurringFrom] = useState<Job | null>(null);

  const getWorkers = (j: typeof jobs[0]): { id: string; name: string }[] => readBlob(j.rooms).workers || [];

  // Unchecked work-order items on a job (0 when there's no work order).
  const uncheckedCount = (job: Job): number => {
    const workOrder = (readBlob(job.rooms).workOrder || []) as { done: boolean }[];
    return workOrder.filter((w) => !w.done).length;
  };

  // Core status write + completion side effects, shared by the single-job
  // setStatus and the bulk bar. No confirm and no reload — callers own those.
  // Resolves true when the status write landed (false = db.patch already
  // toasted why), so callers only confirm success when it really saved.
  // Side effects (AI learning + equipment stamp on complete) live in
  // lib/job-transition, shared with Work mode's Complete Job. Learning here
  // also counts hours recovered from pay_history (getJobLabor).
  // `review`: a job the customer paid up front goes straight to Paid when it
  // is completed; the single-job path queues the automatic review request
  // then (bulk changes don't, so a batch can't text every customer in it).
  const applyStatus = (id: string, status: string, opts?: { review?: boolean }): Promise<boolean> =>
    transitionJob(id, status as Job["status"], {
      jobs: () => useStore.getState().jobs,
      timeEntries: () => useStore.getState().timeEntries,
      actualHours: (j) => getJobLabor(j).totalHrs,
      onSettled: opts?.review
        ? (jobId) => {
            void apiFetch("/api/reviews/queue", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ jobId }),
            }).catch(() => { /* best-effort: Request review is still on the job */ });
          }
        : undefined,
    });

  // Resolves true only when the status was written; false when the paid
  // choice sheet took over, the confirm was cancelled, or the write failed.
  const setStatus = async (id: string, status: string): Promise<boolean> => {
    // Paid while money is still owed (owner/manager): don't just flip the
    // status — the books would say paid with no payment behind it. Ask how
    // they were paid first; nothing is written until they pick.
    if (status === "paid" && isAdmin) {
      const job = jobs.find((j) => j.id === id);
      const due = job ? balanceOf(job).due : 0;
      if (due > 0.009) { setPaidChoice({ jobId: id, due }); return false; }
    }
    // Warn if completing with unchecked work order items
    if (status === "complete") {
      const job = jobs.find((j) => j.id === id);
      const unchecked = job ? uncheckedCount(job) : 0;
      if (unchecked > 0) {
        if (!await useStore.getState().showConfirm(t("jobs.incompleteItems"), `${unchecked} ${unchecked !== 1 ? t("jobs.workOrderItemsPlural") : t("jobs.workOrderItemSingular")} ${t("jobs.stillUncheckedMarkComplete")}`)) return false;
      }
    }
    const ok = await applyStatus(id, status, { review: true });
    loadAll();

    // Status changes are intentionally SILENT. Previously every flip (a)
    // auto-built a client SMS, copied it to the clipboard, and fired a
    // "message copied" toast, and (b) auto-opened the review-request modal on
    // the first complete/paid. Both were pop-ups triggered just by changing
    // status. Messaging the customer is now the explicit "Message customer"
    // button under the detail CTA (messageCustomer), and a review is requested
    // from the manual "Request Review" button in Manage plus the post-payment
    // automation — so changing status no longer pops anything up.
    return ok;
  };

  // Apply bulkStatus to every selected job. One confirm up front (it also
  // flags jobs that still have unchecked work-order items when completing),
  // then the same per-job side effects as setStatus, one reload at the end.
  // Jobs already at the target status are skipped so e.g. a re-complete can't
  // feed the AI learning twice.
  const bulkApply = async () => {
    if (!bulkStatus || !selectedIds.length || bulkBusy) return;
    const targets = jobs.filter((j) => selectedIds.includes(j.id) && j.status !== bulkStatus);
    const label = statusLabel(bulkStatus);
    if (!targets.length) {
      useStore.getState().showToast(`${t("jobs.bulkAlready")} ${label}`, "info");
      return;
    }
    // Bulk Paid with balances still owed → the record-payments sheet instead
    // of a bare status flip (same rule as the single-job dropdown).
    if (bulkStatus === "paid" && isAdmin && targets.some((j) => balanceOf(j).due > 0.009)) {
      setBulkPaid({ method: "cash" });
      return;
    }
    let msg = `${targets.length} ${targets.length === 1 ? t("jobs.bulkJobOne") : t("jobs.bulkJobMany")} → ${label}`;
    if (bulkStatus === "complete") {
      const open = targets.filter((j) => uncheckedCount(j) > 0).length;
      if (open) msg += ` · ${open} ${t("jobs.bulkHaveUnchecked")}`;
    }
    if (!await useStore.getState().showConfirm(t("jobs.bulkConfirmTitle"), msg)) return;
    setBulkBusy(true);
    let n = 0;
    try {
      for (const j of targets) if (await applyStatus(j.id, bulkStatus)) n++;
    } finally {
      setBulkBusy(false);
      await loadAll();
    }
    // Nothing landed: db.patch already toasted why — keep the selection so
    // the owner can retry instead of a green summary over the error.
    if (n === 0) return;
    useStore.getState().showToast(`${t("jobs.bulkUpdated")} ${n} → ${label}`, n < targets.length ? "warning" : "success");
    setSelectedIds([]);
    setBulkStatus("");
    setSelectMode(false);
  };

  // Confirm on the bulk-Paid sheet: each owing job gets ONE payment for its
  // remaining balance through the same /api/payments/record call as the
  // Record payment sheet (server flips it to paid once covered); jobs with
  // nothing owed just take the status. Sequential so a failure is counted
  // per job and never double-posts.
  const confirmBulkPaid = async () => {
    if (!bulkPaid || bulkPaid.busy) return;
    const method = bulkPaid.method;
    const targets = jobs.filter((j) => selectedIds.includes(j.id) && j.status !== "paid");
    const owing = targets.filter((j) => balanceOf(j).due > 0.009);
    const settled = targets.filter((j) => balanceOf(j).due <= 0.009);
    setBulkPaid({ method, busy: true });
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    let recorded = 0;
    try {
      for (const j of owing) {
        const amount = balanceOf(j).due;
        try {
          const res = await apiFetch("/api/payments/record", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // skipReview: a bulk cleanup must not text every customer in the
            // batch a review request (the single-job sheet still schedules it).
            // markPaid: the owner chose Paid, so it closes even if never completed.
            body: JSON.stringify({ jobId: j.id, amount, method, ref: crypto.randomUUID(), skipReview: true, markPaid: true }),
          });
          if (res.ok) { ok++; recorded += amount; } else failed++;
        } catch { failed++; }
      }
      // Already-covered jobs are status-only flips, not payments — they count
      // toward failures (so a failed flip warns) but not "Recorded N payments".
      for (const j of settled) {
        if (!(await applyStatus(j.id, "paid"))) failed++;
      }
    } finally {
      setBulkBusy(false);
      await loadAll();
    }
    setBulkPaid(null);
    const done = t("jobs.bulkPaidDone").replace("{n}", String(ok)).replace("{amt}", recorded.toFixed(2));
    // One toast slot — a failure line rides along with the summary rather
    // than replacing it.
    if (failed > 0) useStore.getState().showToast(`${done} · ${t("jobs.bulkPaidSomeFailed").replace("{n}", String(failed))}`, "warning");
    else useStore.getState().showToast(done, "success");
    setSelectedIds([]);
    setBulkStatus("");
    setSelectMode(false);
  };

  // Archive = hide from the work tabs (reversible from the Archive tab).
  // Returns how many writes landed (db.patch toasts its own failures).
  const archiveMany = async (ids: string[]): Promise<number> => {
    const at = new Date().toISOString();
    let n = 0;
    for (const id of ids) {
      if (await db.patch("jobs", id, { archived: true, archived_at: at })) n++;
    }
    await loadAll();
    return n;
  };
  const archiveJob = async (job: Job) => {
    if (!(await archiveMany([job.id]))) return;
    useStore.getState().showToast(t("jobs.archivedToast"), "success");
    setDetailJobId(null);
  };
  const bulkArchive = async () => {
    if (!selectedIds.length || bulkBusy) return;
    const ids = selectedIds.filter((id) => !jobs.find((j) => j.id === id)?.archived);
    setBulkBusy(true);
    let n = 0;
    try { n = await archiveMany(ids); } finally { setBulkBusy(false); }
    // Nothing landed: db.patch already toasted why — keep the selection so
    // the owner can retry instead of a green "Archived 0" over the error.
    if (n === 0) return;
    useStore.getState().showToast(t("jobs.archivedMany").replace("{n}", String(n)), n < ids.length ? "warning" : "success");
    setSelectedIds([]);
    setBulkStatus("");
    setSelectMode(false);
  };

  // Tenant/resident variant of a status update. Deliberately NO totals and
  // NO status/pay link — that page shows the quote price, which is between
  // the contractor and the paying client (the property manager).
  const tenantUpdateMsg = (job: Job, resName: string): string => {
    const orgName = org?.name || "us";
    const prop = job.property || "your home";
    const hello = resName ? `Hi ${resName.split(/\s+/)[0]}! ` : "Hi! ";
    switch (job.status) {
      case "scheduled":
        return `${hello}This is ${orgName} — repairs at ${prop} are scheduled${job.job_date ? ` for ${job.job_date}` : ""}. See you then!`;
      case "active":
        return `${hello}This is ${orgName} — we're on our way to ${prop}.`;
      case "complete":
      case "invoiced":
      case "paid":
        return `${hello}Work at ${prop} is complete — thanks for having us! — ${orgName}`;
      default:
        return `${hello}This is ${orgName} — your property manager has asked us to handle some repairs at ${prop}. We'll be in touch to schedule.`;
    }
  };

  // Client + (optional) tenant recipient list for the send strip. The tenant
  // only becomes a separate chip when they have their OWN phone number.
  // visit: an on-the-way / scheduled / done update. On a property-manager job
  // those go to the resident first (lib/sms-recipient's rule); money texts
  // (quote, invoice) keep the paying client first.
  const stripRecipients = (job: Job, clientMsg: string, visit = false): StripRecipient[] => {
    const cust = job.customer_id ? customers.find((c) => c.id === job.customer_id) : undefined;
    const clientPhone = cust?.phone || "";
    const list: StripRecipient[] = [
      { label: (job.client || cust?.name || "Client").split(/\s+/).slice(0, 2).join(" "), phone: clientPhone, email: cust?.email || "", message: clientMsg, pick: "client" },
    ];
    const res = residentOnJob(job.rooms);
    if (res.phone && res.phone.replace(/[^\d]/g, "") !== clientPhone.replace(/[^\d]/g, "")) {
      list.push({
        label: res.name ? `${t("jobs.tenantLabel")} · ${res.name.split(/\s+/)[0]}` : t("jobs.tenantLabel"),
        phone: res.phone,
        email: res.email,
        message: tenantUpdateMsg(job, res.name),
        pick: "resident",
      });
    }
    if (visit && list.length > 1 && isPropertyManager(cust)) list.reverse();
    return list;
  };

  // "Message customer" button under the CTA. Builds a status-aware, editable
  // text and opens the send strip (native SMS / Copy). This is the explicit
  // opt-in that replaced the old auto-copy-to-clipboard on every status change.
  // followUp: a nudge on a quote that already went out (the "Follow up" CTA).
  const messageCustomer = async (job: Job, opts?: { followUp?: boolean }) => {
    const orgName = org?.name || "us";
    const prop = job.property || "your property";
    const name = job.client || "there";
    let url = "";
    // A lead has no quote yet — its acknowledgement carries no link.
    if (job.status !== "lead") {
      try { url = await getStatusLink(job.id); } catch { url = ""; }
    }
    let msg: string;
    let tierOptions: SendTierOption[] | undefined;
    let tierStart: string | null = null;
    switch (job.status) {
      case "lead":
        msg = `Hi ${name}! Thanks for reaching out to ${orgName} about ${prop}. Got your request — I'll put a quote together and get back to you shortly.`;
        break;
      case "quoted":
      case "accepted": {
        if (opts?.followUp && job.status === "quoted") {
          msg = `Hi ${name}! Just checking in on the quote for ${prop} — happy to answer questions or adjust anything. Review & approve here: ${url}`;
          break;
        }
        // Three tiers: list Essential / Complete / Premium (same wording as
        // QuoteForge's Send). Once a tier was picked (acceptedTier), total IS
        // that price.
        let totalLine = `Total: $${(job.total || 0).toFixed(2)}`;
        const quoteMsg = (line: string) => `Hi ${name}! Here's your quote from ${orgName} for ${prop}:\n\n${line}\n\nView details & approve: ${url}`;
        {
          // Malformed rooms → readBlob's {} → plain total.
          const d = readBlob(job.rooms);
          const open = d.tieredQuote && !d.acceptedTier;
          const tierItems = ((Array.isArray(d.rooms) ? d.rooms : []) as Room[]).flatMap((r) => r?.items || []);
          const line = open ? tierPriceLine(d.tierTotals as Record<string, unknown> | null, visibleTiers(tierItems)) : null;
          if (line) totalLine = line;
          // Send all tiers, or just one (the customer then sees one price).
          const choices = open
            ? sendTierChoices(((Array.isArray(d.rooms) ? d.rooms : []) as Room[]).flatMap((r) => r?.items || []), d.tierTotals as Record<string, unknown> | null)
            : null;
          if (choices) {
            tierOptions = tierSendOptions(choices, quoteMsg, totalLine);
            tierStart = readSentTier(d);
          }
        }
        msg = quoteMsg(totalLine);
        break;
      }
      case "scheduled":
        msg = `Hi ${name}! Your job at ${prop} has been scheduled. View details: ${url}`;
        break;
      case "active":
        msg = `Hi ${name}! We're on our way to ${prop}. Track progress: ${url}`;
        break;
      case "complete":
        msg = `Hi ${name}! Work is complete at ${prop}. View details & sign off: ${url}`;
        break;
      case "invoiced":
        msg = invoiceText(job, url);
        break;
      case "paid":
        msg = `Thank you ${name}! Payment received for ${prop}. We appreciate your business!\n\n— ${orgName}`;
        break;
      default:
        msg = `Hi ${name}! Here's an update on your job at ${prop}:${url ? ` ${url}` : ""}`;
    }
    const visit = job.status === "scheduled" || job.status === "active" || job.status === "complete";
    const recipients = stripRecipients(job, msg, visit);
    const isQuote = job.status === "quoted" || job.status === "accepted";
    setSendStrip({
      jobId: job.id,
      kind: job.status === "quoted" ? "quote" : undefined,
      title: isQuote ? t("jobs.sendQuote") : job.status === "invoiced" ? t("jobs.sendInvoice") : t("jobs.messageCustomer"),
      subject: isQuote ? `Quote — ${prop}` : job.status === "invoiced" ? `Invoice — ${prop}` : `${orgName} — ${prop}`,
      recipients,
      tierOptions,
      tierStart,
    });
  };

  // "Send to customer" on a change order: a ready text with what it is, the
  // price, and the job link where they approve it. Only the customer gets it.
  const sendChangeOrderMsg = async (job: Job, co: ChangeOrder) => {
    let url = "";
    try { url = await getStatusLink(job.id); } catch { url = ""; }
    const prop = job.property || "your property";
    const msg = `Hi ${job.client || "there"}! While working at ${prop} we found something extra: ${co.title} (${coAmountText(co.amount)}).${co.note ? ` ${co.note}` : ""}\n\nPlease review and approve it here before we go ahead: ${url}`;
    setSendStrip({
      jobId: job.id,
      title: t("co.sendTitle"),
      subject: `Change order — ${prop}`,
      recipients: stripRecipients(job, msg).slice(0, 1),
    });
  };

  // Paid-to-date / balance — what the customer actually still owes.
  // (balanceOf + the invoice wording live in lib/job-send.ts, shared with
  // Work mode's "Complete & invoice" step.)
  const invoiceText = (job: Job, url: string) =>
    buildInvoiceText(job, { url, orgName: org?.name, payOnline: cardsOnline(org) });

  // "Send invoice": a ready-to-send text with the balance + the job link
  // (the customer pays there). The job flips to Invoiced when it's sent.
  const sendInvoice = async (job: Job) => {
    let url = "";
    try { url = await getStatusLink(job.id); } catch { url = ""; }
    const recipients = stripRecipients(job, invoiceText(job, url));
    setSendStrip({ jobId: job.id, kind: "invoice", title: t("jobs.sendInvoice"), subject: `Invoice — ${job.property || ""}`, recipients });
  };
  // A follow-up re-stamps quote_sent_at too — it's the "last contacted" mark.
  // quiet: the caller already toasted (Copy says "copied"; one toast slot).
  // The success toast only shows when the write landed — on a failure
  // db.patch's error toast stays up instead of being replaced by "sent".
  const markSent = (jobId: string, kind?: "invoice" | "quote", quiet?: boolean) => {
    const toast = useStore.getState().showToast;
    if (kind === "quote") {
      void markQuoteSent(jobId).then((ok) => { loadAll(); if (ok && !quiet) toast(t("jobs.quoteMarkedSent"), "success"); });
      return;
    }
    if (kind !== "invoice") return;
    const job = jobs.find((j) => j.id === jobId);
    if (job?.status === "complete") void setStatus(jobId, "invoiced").then((ok) => { if (ok && !quiet) toast(t("jobs.invoiceMarkedSent"), "success"); });
  };

  // Card on file (lib/payments/saved-card.ts): charge what's owed to the
  // customer's saved card after a confirm, or remove the card. The server
  // clamps the amount to the live balance and won't charge twice on a retry.
  const [cardBusy, setCardBusy] = useState(false);
  const chargeSavedCard = async (job: Job, cust: Customer, amount: number) => {
    const card = savedCardLabel(cust.card_brand, cust.card_last4);
    const ok = await useStore.getState().showConfirm(
      t("jobs.chargeCardTitle"),
      t("jobs.chargeCardBody").replace("{amt}", amount.toFixed(2)).replace("{name}", cust.name || "").replace("{card}", card),
      { confirmLabel: t("jobs.chargeCard").replace("{card}", card) },
    );
    if (!ok) return;
    setCardBusy(true);
    try {
      const res = await apiFetch("/api/payments/charge-saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.id, amount }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        useStore.getState().showToast(t("jobs.chargeCardDone").replace("{amt}", Number(data.paidNow || amount).toFixed(2)), "success");
      } else {
        useStore.getState().showToast(data?.error || t("jobs.failedCreatePayment"), "error");
      }
    } catch {
      useStore.getState().showToast(t("jobs.failedCreatePayment"), "error");
    } finally {
      setCardBusy(false);
      await loadAll().catch(() => { /* next refresh picks it up */ });
    }
  };
  const removeSavedCard = async (cust: Customer) => {
    const card = savedCardLabel(cust.card_brand, cust.card_last4);
    const ok = await useStore.getState().showConfirm(
      t("jobs.removeCardTitle"),
      t("jobs.removeCardBody").replace("{name}", cust.name || "").replace("{card}", card),
      { danger: true, confirmLabel: t("jobs.removeCard") },
    );
    if (!ok) return;
    try {
      const res = await apiFetch("/api/payments/saved-card", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: cust.id }),
      });
      const data = await res.json().catch(() => ({}));
      useStore.getState().showToast(res.ok ? t("jobs.removeCardDone") : (data?.error || "Couldn't remove the card."), res.ok ? "success" : "error");
    } catch {
      useStore.getState().showToast("Couldn't remove the card.", "error");
    }
    await loadAll().catch(() => { /* next refresh picks it up */ });
  };

  // markPaid: opened from the Paid status choice, so a payment covering the
  // job closes it as Paid even if it was never marked complete. Opened from
  // Record payment it's just money in: a job paid in full before the work is
  // done stays where it is and closes when it's completed.
  const openRecordPay = (job: Job, markPaid = false) => {
    const { due } = balanceOf(job);
    setRecordPay({ jobId: job.id, amount: due > 0 ? due.toFixed(2) : "", method: "cash", ref: crypto.randomUUID(), markPaid });
  };
  const saveRecordPay = async () => {
    if (!recordPay || recordPay.busy) return;
    const amount = parseFloat(recordPay.amount);
    const toast = useStore.getState().showToast;
    if (!(amount > 0)) { toast(t("jobs.enterAmount"), "warning"); return; }
    // More than the balance? Probably a typo — the first tap shows a warning,
    // the second saves it as entered.
    const rj = jobs.find((j) => j.id === recordPay.jobId);
    const due = rj ? balanceOf(rj).due : 0;
    if (amount > due + 0.009 && !recordPay.confirmOver) { setRecordPay({ ...recordPay, confirmOver: true }); return; }
    setRecordPay({ ...recordPay, busy: true });
    try {
      const res = await apiFetch("/api/payments/record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: recordPay.jobId, amount, method: recordPay.method, ref: recordPay.ref, markPaid: recordPay.markPaid === true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(data.error || t("jobs.recordFailed"), "error"); setRecordPay((r) => (r ? { ...r, busy: false } : r)); return; }
      setRecordPay(null);
      await loadAll();
      toast(data.fullyPaid ? t(data.settled === false ? "jobs.paidUpFront" : "jobs.paidInFull") : t("jobs.paymentRecordedBalance").replace("{due}", Number(data.balance || 0).toFixed(2)), "success");
    } catch {
      toast(t("jobs.recordFailed"), "error");
      setRecordPay((r) => (r ? { ...r, busy: false } : r));
    }
  };

  // The X on a job photo: one confirm, then the photo comes off the job for
  // good (lib/job-write removePhoto, merged onto the server's blob).
  const removeJobPhoto = async (jobId: string, url: string) => {
    const st = useStore.getState();
    if (!await st.showConfirm(t("jobs.removePhotoTitle"), t("jobs.removePhotoBody"), { danger: true, confirmLabel: t("common.remove") })) return;
    const r = await patchBlob(jobId, removePhoto(url));
    if (r.ok) {
      st.showToast(t("jobs.photoRemoved"), "success");
      // Now that it's off the job, delete the stored file too, unless another
      // job still uses it (the server checks). Best-effort and silent.
      void apiFetch("/api/jobs/photo-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, url }),
      }).catch(() => { /* the file just stays in storage */ });
    }
    else if (r.reason === "network" || r.reason === "no-job" || r.reason === "unreadable") st.showToast(t("jobs.photoNotRemoved"), "error");
    // "rejected": the database write already showed its own message.
  };

  const deleteJob = async (id: string) => {
    const prop = jobs.find((j) => j.id === id)?.property;
    if (await useStore.getState().showConfirm(t("jobs.deleteJobTitle"), t("jobs.deleteJobBodyNamed").replace("{prop}", prop || t("jobs.noAddress")))) {
      await db.del("jobs", id);
      // Take its visits off the schedule too: entries linked to this job, and
      // legacy (unlinked) entries at its address when no other job is there.
      const st = useStore.getState();
      const addr = (prop || "").trim().toLowerCase();
      const otherAtAddr = !!addr && st.jobs.some((j) => j.id !== id && (j.property || "").trim().toLowerCase() === addr);
      const visits = st.schedule.filter((e) => e.job_id === id
        || (!e.job_id && !!addr && !otherAtAddr && (e.job || "").trim().toLowerCase() === addr));
      for (const e of visits) await db.del("schedule", e.id);
      // The crew booked on it hear it's off their schedule.
      sendScheduleNotices(visits.flatMap((e) => noticesFor(e, null)));
      setDetailJobId(null);
      loadAll();
    }
  };


  const escapeHtml = (s: string) =>
    String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // Before / after photos on the invoice — per-job choices (rooms.
  // invoiceBeforePhotos / invoiceAfterPhotos, default off) toggled next to the
  // Invoice PDF button.
  type InvoicePhotoKey = "invoiceBeforePhotos" | "invoiceAfterPhotos";
  const jobRoomsOf = (j: Job): Record<string, unknown> => readBlob(j.rooms);
  const jobPhotosOf = (j: Job, type: "before" | "after"): { url: string; label?: string }[] => {
    const ph = jobRoomsOf(j).photos;
    return Array.isArray(ph) ? (ph as { url?: string; label?: string; type?: string }[])
      .filter((p) => p && p.type === type && typeof p.url === "string" && p.url)
      .map((p) => ({ url: p.url as string, label: p.label })) : [];
  };
  const setInvoicePhotos = (j: Job, key: InvoicePhotoKey, on: boolean) => {
    // Flips on screen now; the blob write is queued behind any other.
    void patchBlob(j.id, { [key]: on });
  };

  const generateInvoice = (j: typeof jobs[0]) => {
    const today = new Date().toLocaleDateString("en-US", {
      year: "numeric", month: "long", day: "numeric",
    });
    const invoiceNum = "INV-" + j.id.slice(0, 6).toUpperCase();
    const orgName = org?.name || "Service Provider";
    // A deposit already collected comes off what's due.
    const { paid: paidSoFar, clearing: clearingNow, due: balanceDueNow } = balanceOf(j);

    // Totals breakdown. The invoice used to print only labor + materials + the
    // grand total, so a per-quote discount was invisible (and labor+materials
    // didn't reconcile with the discounted total). Rebuild the same cascade the
    // quote PDF shows: subtotal → trip fee → discount → tax → total. `j.total`
    // is authoritative — it's what Stripe charges, already post-discount+tax
    // (QuoteForge stores lockTotal = baseAfterDiscount + tax) — so the tax line
    // is derived as the reconciling remainder and every line foots to it
    // exactly, even if an org setting changed since the quote was saved.
    const subtotal = Math.round(((j.total_labor || 0) + (j.total_mat || 0)) * 100) / 100;
    // Approved change orders print on their own lines; the first line is the
    // original estimate without them (the row totals include them).
    const invCos = readChangeOrders(j.rooms).filter((c) => c.status === "approved");
    const invCo = coSum(j.rooms);
    // Malformed rooms → readBlob's {} → no discount line.
    const discParsed = readDiscount(readBlob(j.rooms).discount);
    // Flat-price quote: the invoice shows one price, never hours / labor split.
    const flatInv = flatPricingFor(readBlob(j.rooms), org);
    const tripFee = org?.trip_fee || 0;
    const preBase = subtotal + tripFee;
    const discountAmount = discParsed
      ? (discParsed.type === "percent"
          ? Math.round(preBase * (discParsed.value / 100) * 100) / 100
          : Math.min(preBase, discParsed.value))
      : 0;
    const discountLabel = discParsed
      ? (discParsed.label && discParsed.label.trim()
          ? discParsed.label.trim()
          : (discParsed.type === "percent"
              ? `Discount (${discParsed.value}%)`
              : `Discount ($${discParsed.value.toFixed(2)} off)`))
      : "";
    const grand = j.total || 0;
    // Trip fee shows on its own line when set; the remaining gap (tax + any
    // drift) is the tax line. If trip-fee drift would push tax negative, fold
    // it into a combined "Tax & fees" line rather than printing a negative.
    let showTrip = tripFee > 0;
    let feeLabel = "Tax";
    let feeAmt = Math.round((grand - subtotal - tripFee + discountAmount) * 100) / 100;
    if (showTrip && feeAmt < 0) {
      showTrip = false;
      feeLabel = "Tax & fees";
      feeAmt = Math.round((grand - subtotal + discountAmount) * 100) / 100;
    }
    const totalsRows =
      `<tr><td>Subtotal</td><td class="r" style="width:120px">$${subtotal.toFixed(2)}</td></tr>` +
      (showTrip ? `<tr><td>Trip Fee</td><td class="r">$${tripFee.toFixed(2)}</td></tr>` : "") +
      (discountAmount > 0 ? `<tr style="color:#C00000"><td>${escapeHtml(discountLabel)}</td><td class="r">-$${discountAmount.toFixed(2)}</td></tr>` : "") +
      (feeAmt > 0.005 ? `<tr><td>${feeLabel}</td><td class="r">$${feeAmt.toFixed(2)}</td></tr>` : "");

    // What the work was (the job summary), not a generic "Property repairs".
    const workLine = invoiceWorkLine(readBlob(j.rooms), j.property);
    const jr = jobRoomsOf(j);
    const beforePics = jr.invoiceBeforePhotos === true ? jobPhotosOf(j, "before") : [];
    const afterPics = jr.invoiceAfterPhotos === true ? jobPhotosOf(j, "after") : [];
    const photoGrid = (pics: { url: string; label?: string }[]) => `<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:14px">
${pics.map((p) => `  <figure style="margin:0;break-inside:avoid;page-break-inside:avoid">
    <img src="${escapeHtml(p.url).replace(/"/g, "%22")}" alt="" style="width:100%;height:220px;object-fit:cover;border-radius:6px;border:1px solid #ddd;display:block"/>
    ${p.label ? `<figcaption style="font-size:11px;color:#555;margin-top:4px">${escapeHtml(p.label)}</figcaption>` : ""}
  </figure>`).join("")}
</div>`;
    const sub = (txt: string) => `<div style="font-family:Oswald,sans-serif;font-size:12px;text-transform:uppercase;letter-spacing:.1em;color:#666;margin:4px 0 6px">${txt}</div>`;
    const invoicePhotosHtml = beforePics.length && afterPics.length
      ? `<h2>Before &amp; After</h2>${sub("Before")}${photoGrid(beforePics)}${sub("After")}${photoGrid(afterPics)}`
      : afterPics.length
        ? `<h2>Completed Work</h2>${photoGrid(afterPics)}`
        : beforePics.length
          ? `<h2>Before Photos</h2>${photoGrid(beforePics)}`
          : "";

    const body = `
<section class="grid-2" style="margin-bottom:18px">
  <div class="box">
    <div class="label">Bill To</div>
    <div class="value">${escapeHtml(j.client || "Client")}</div>
  </div>
  <div class="box">
    <div class="label">Property</div>
    <div class="value">${escapeHtml(j.property)}</div>
  </div>
  <div class="box">
    <div class="label">Job Date</div>
    <div class="value">${escapeHtml(j.job_date || "—")}</div>
  </div>
  <div class="box">
    <div class="label">Payment Terms</div>
    <div class="value">Due Upon Receipt</div>
  </div>
</section>

<h2>Services Rendered</h2>
<table>
  <thead>
    <tr>
      <th>Description</th>
      ${flatInv ? "" : `<th class="r" style="width:80px">Hours</th>
      <th class="r" style="width:90px">Labor</th>
      <th class="r" style="width:90px">Materials</th>`}
      <th class="r" style="width:90px">Total</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><b>${escapeHtml(workLine.title)}</b><br/><span class="dim" style="font-size:11px">${workLine.fromJob ? escapeHtml(j.property) + " · " : ""}Per accepted estimate, work completed ${escapeHtml(j.job_date || "")}</span></td>
      ${flatInv ? "" : `<td class="r">${Math.max(0, (j.total_hrs || 0) - invCo.hrs).toFixed(1)}</td>
      <td class="r">$${Math.max(0, (j.total_labor || 0) - invCo.labor).toFixed(2)}</td>
      <td class="r">$${Math.max(0, (j.total_mat || 0) - invCo.mat).toFixed(2)}</td>`}
      <td class="r">$${(subtotal - invCo.amount).toFixed(2)}</td>
    </tr>
    ${invCos.map((c) => `<tr>
      <td><b>Change order #${c.n}: ${escapeHtml(c.title)}</b>${c.note ? `<br/><span class="dim" style="font-size:11px">${escapeHtml(c.note)}</span>` : ""}</td>
      ${flatInv ? "" : `<td class="r">${c.hours ? c.hours.toFixed(1) : ""}</td>
      <td class="r">${c.amount < 0 ? "-" : ""}$${Math.abs(c.amount - (c.materials || 0)).toFixed(2)}</td>
      <td class="r">$${(c.materials || 0).toFixed(2)}</td>`}
      <td class="r">${c.amount < 0 ? "-" : ""}$${Math.abs(c.amount).toFixed(2)}</td>
    </tr>`).join("")}
  </tbody>
</table>

<table style="margin:16px 0 6px">
  <tbody>
    ${totalsRows}
  </tbody>
</table>

<section style="margin:12px 0 20px;padding:22px 26px;background:linear-gradient(135deg,#f0f4f8 0%,#e8eef5 100%);border-radius:10px;border-left:4px solid #2E75B6;display:flex;justify-content:space-between;align-items:center">
  <div>
    <div style="font-family:Oswald,sans-serif;font-size:11px;text-transform:uppercase;color:#888;letter-spacing:.12em">${paidSoFar > 0 || clearingNow > 0 ? "Balance Due" : "Total Amount Due"}</div>
    <div style="font-size:11px;color:#666;margin-top:2px">Reference: ${invoiceNum}</div>
    ${paidSoFar > 0 || clearingNow > 0 ? `<div style="font-size:11.5px;color:#444;margin-top:6px">Invoice total $${(j.total || 0).toFixed(2)}${paidSoFar > 0 ? ` · Paid $${paidSoFar.toFixed(2)}` : ""}${clearingNow > 0 ? ` · Bank payment clearing $${clearingNow.toFixed(2)}` : ""}</div>` : ""}
  </div>
  <div style="font-family:Oswald,sans-serif;font-size:34px;color:#2E75B6;font-weight:700">$${balanceDueNow.toFixed(2)}</div>
</section>

${invoicePhotosHtml}
<h2>Payment Terms</h2>
<div style="font-size:11.5px;color:#444;line-height:1.7">
  <p>Payment is due upon receipt unless other arrangements have been made.</p>
  <p style="margin-top:6px">Please make checks payable to <b>${escapeHtml(orgName)}</b>${org?.address ? " and mail to " + escapeHtml(org.address) : ""}.</p>
  <p style="margin-top:6px">For questions about this invoice, contact ${org?.phone ? escapeHtml(org.phone) : ""}${org?.phone && org?.email ? " or " : ""}${org?.email ? escapeHtml(org.email) : ""}.</p>
</div>

<div class="tape"></div>

<div style="text-align:center;font-size:11px;color:#666;margin-top:8px">
  Thank you for your business.
</div>
`;

    const html = wrapPrint(
      {
        orgName,
        orgPhone: org?.phone,
        orgEmail: org?.email,
        orgAddress: org?.address,
        orgLicense: org?.license_num,
        orgLogo: org?.logo_url,
        accent: org?.brand_color,
        accent2: org?.brand_color_2,
        docTitle: "Invoice",
        docNumber: invoiceNum,
        docDate: today,
        docSubtitle: j.property,
      },
      body,
    );
    if (!openPrint(html)) {
      useStore.getState().showToast(t("jobs.allowPopupsInvoice"), "error");
    }
  };

  // Status-aware primary action for the detail header — the single
  // "what's next" button that advances a job through its lifecycle,
  // wired to the handlers that already exist on this screen.
  // Quote building/sending and recording money are owner/manager actions
  // (onEditJob is only passed to admins), so a tech sees no CTA there.
  const primaryCTA = (dj: typeof jobs[0]): { label: string; icon: string; onClick: () => void } | null => {
    switch (dj.status) {
      case "lead": {
        if (!onEditJob) return null;
        const draft = leadDraftTotal(dj.rooms);
        return draft !== null
          ? { label: t("jobs.reviewDraft").replace("{amt}", `$${Math.round(draft).toLocaleString()}`), icon: "sparkle", onClick: () => onEditJob(dj.id) }
          : { label: t("jobs.buildQuote"), icon: "quote", onClick: () => onEditJob(dj.id) };
      }
      // Quoted: SEND is the next step (editing stays one tap away in Work /
      // the Money pencil); once it's out, the next step is a follow-up nudge.
      case "quoted":
        if (!onEditJob) return null;
        // Marked "quoted" but no quote was ever built: build it, don't send $0.
        if (jobMoney(dj).state === "none") return { label: t("jobs.buildQuote"), icon: "quote", onClick: () => onEditJob(dj.id) };
        return !dj.quote_sent_at
          ? { label: t("jobs.sendQuote"), icon: "send", onClick: () => { void messageCustomer(dj); } }
          : { label: t("jobs.followUp"), icon: "send", onClick: () => { void messageCustomer(dj, { followUp: true }); } };
      case "accepted":  return { label: t("jobs.schedule"), icon: "schedule", onClick: () => (onScheduleJob ? onScheduleJob(dj.property, dj.id) : setPage("sched")) };
      case "scheduled": return { label: t("jobs.markActive"), icon: "play", onClick: () => setStatus(dj.id, "active") };
      case "active":    return { label: t("jobs.markComplete"), icon: "check", onClick: () => setStatus(dj.id, "complete") };
      case "complete":  return { label: t("jobs.sendInvoice"), icon: "send", onClick: () => { void sendInvoice(dj); } };
      case "invoiced":  return isAdmin ? { label: t("jobs.recordPayment"), icon: "checkCircle", onClick: () => openRecordPay(dj) } : null;
      case "paid": {
        // Review already queued/sent (or automation off) → the only thing
        // left is filing it away.
        if (shouldPromptReview(dj, org, reviewRequests)) return { label: t("jobs.requestReview"), icon: "star", onClick: () => setReviewJob(dj) };
        return dj.archived ? null : { label: t("jobs.doneArchive"), icon: "package", onClick: () => { void archiveJob(dj); } };
      }
      default:          return null;
    }
  };

  // ── PHASE 2: Job detail screen ──────────────────────────────
  // Separate-screen detail (per the redesign mockup): replaces the Jobs
  // list when a card is opened (detailJobId). Computed as a VALUE, not an
  // early return, so the modals at the end of the main return — recurring,
  // review, QR-collect — still render while the detail screen is open.
  const detailScreen = (() => {
    if (!detailJobId) return null;
    const dj = jobs.find((x) => x.id === detailJobId);
    if (!dj) return null;
      const cta = primaryCTA(dj);
      const djLead = dj.status === "lead" ? (() => {
        try {
          const data = readBlob(dj.rooms);
          return {
            description: data?.leadDescription as string | undefined,
            photos: (Array.isArray(data?.leadPhotos) ? data.leadPhotos : []) as string[],
            // Website quote-form text consent (absent on older/other leads).
            smsConsent: typeof data?.smsConsent?.granted === "boolean" ? (data.smsConsent.granted as boolean) : null,
          };
        } catch { return null; }
      })() : null;
      // Editable job number + notes live in the rooms blob (no schema
      // migration), same pattern as jobNotes / workOrder.
      const djRoomsData: Record<string, unknown> = readBlob(dj.rooms);
      const djJobNumber = typeof djRoomsData.jobNumber === "string" ? djRoomsData.jobNumber : "";
      const djSummary = jobSummary(djRoomsData);
      return (
        <>
          {/* Topbar — back · JOB · print */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 11 }}>
            <button className="bo" onClick={closeDetail} style={{ fontSize: 14, padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Icon name="back" size={15} /> {isDeepLinkedDetail ? t("common.back") : t("nav.jobs")}
            </button>
            <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 20, letterSpacing: ".5px" }}>{t("jobs.jobUpper")}</div>
            <button className="bo" onClick={() => setPrintSheet(true)} title={t("common.print")} aria-label={t("common.print")} style={{ padding: "6px 9px", display: "inline-flex", alignItems: "center" }}>
              <Icon name="print" size={15} />
            </button>
          </div>

          {/* Detail header */}
          <div className="dhead">
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontFamily: "Oswald", letterSpacing: ".1em", textTransform: "uppercase", color: "#9db4d6", flexShrink: 0 }}>{t("jobs.jobNumberLabel")}</span>
              <input
                key={dj.id}
                defaultValue={djJobNumber}
                placeholder="—"
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  if (val === djJobNumber) return; // blank stays blank — no write
                  void patchBlob(dj.id, { jobNumber: val }).then((r) => { if (r.ok && r.changed) void loadAll(); });
                }}
                style={{ flex: 1, background: "rgba(255,255,255,0.06)", border: "1px solid #243a5e", borderRadius: 6, padding: "3px 8px", fontFamily: "Oswald", fontSize: 15, color: "inherit", maxWidth: 150 }}
              />
            </div>
            <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 20, letterSpacing: ".4px" }}>
              {dj.property || t("jobs.noAddress")}
            </div>
            {dj.client && <div style={{ fontSize: 13.5, color: "#9db4d6", marginTop: 2 }}>{dj.client}</div>}
            {/* One-tap contact — call / text / email the customer on file. */}
            {(() => {
              const cust = dj.customer_id ? customers.find((c) => c.id === dj.customer_id) : undefined;
              const digits = (cust?.phone || "").replace(/[^\d+]/g, "");
              if (!digits && !cust?.email) return null;
              const chip = { fontSize: 13, padding: "4px 10px", display: "inline-flex", alignItems: "center", gap: 5, textDecoration: "none", fontFamily: "var(--font-heading)", textTransform: "uppercase" as const, letterSpacing: ".06em" };
              return (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                  {digits && (
                    <a className="bo" href={`tel:${digits}`} style={chip}>
                      <Icon name="phone" size={13} /> {t("jobs.call")}
                    </a>
                  )}
                  {digits && (
                    <button type="button" className="bo" onClick={() => { void messageCustomer(dj); }} style={chip}>
                      <Icon name="send" size={13} /> {t("jobs.textCustomer")}
                    </button>
                  )}
                  {cust?.email && (
                    <a className="bo" href={`mailto:${cust.email}`} style={chip}>
                      <Icon name="mail" size={13} /> {t("jobs.email")}
                    </a>
                  )}
                </div>
              );
            })()}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10, gap: 8 }}>
              <button
                type="button"
                onClick={() => setStatusSheet("job")}
                aria-label={t("jobs.jobStatus")}
                aria-haspopup="dialog"
                style={{
                  fontFamily: "Oswald", fontSize: 13, fontWeight: 600, textTransform: "uppercase", letterSpacing: ".06em",
                  color: statusColor(dj.status), backgroundColor: statusColor(dj.status) + "1f",
                  border: `1px solid ${statusColor(dj.status)}66`, borderRadius: 999,
                  padding: "3px 20px 3px 10px", cursor: "pointer",
                  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5'%3E%3Cpath fill='${encodeURIComponent(statusColor(dj.status))}' d='M0 0 L8 0 L4 5 Z'/%3E%3C/svg%3E")`,
                  backgroundRepeat: "no-repeat", backgroundPosition: "right 8px center",
                }}
              >
                {statusLabel(dj.status || "quoted")}
              </button>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 24, color: "var(--color-money)" }}>${(dj.total || 0).toFixed(0)}</div>
                {/* A deposit is in but the job isn't paid off — say what's left. */}
                {((dj.amount_paid || 0) > 0 || balanceOf(dj).clearing > 0) && dj.status !== "paid" && (() => {
                  const { paid, clearing, due } = balanceOf(dj);
                  // Paid up front: nothing owed, the work just isn't done yet.
                  if (isPaidUp(dj)) {
                    return (
                      <div style={{ fontSize: 12, marginTop: -2, color: "var(--color-success)" }}>
                        {t("jobs.prepaidTag")}
                      </div>
                    );
                  }
                  return (
                    <div className="dim" style={{ fontSize: 12, marginTop: -2 }}>
                      {clearing > 0
                        ? t("jobs.clearingDue").replace("{amt}", clearing.toFixed(2)).replace("{due}", due.toFixed(2))
                        : t("jobs.paidDue").replace("{paid}", paid.toFixed(2)).replace("{due}", due.toFixed(2))}
                    </div>
                  );
                })()}
              </div>
            </div>
            {dj.property && (
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dj.property)}`}
                target="_blank" rel="noopener noreferrer"
                style={{ fontSize: 13, color: "#7fb6ff", display: "inline-flex", alignItems: "center", gap: 5, marginTop: 9, textDecoration: "none" }}
              >
                <Icon name="mapPin" size={13} /> {t("jobs.showOnMap")}
              </a>
            )}
          </div>

          {/* Status-aware primary action */}
          {cta && (
            <button className="bb mb" onClick={cta.onClick} style={{ width: "100%", padding: "11px", fontFamily: "Oswald", fontSize: 16, letterSpacing: ".4px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
              <Icon name={cta.icon} size={16} /> {cta.label}
            </button>
          )}
          {/* Crew can't log money — tell them who does instead of a dead end. */}
          {!cta && dj.status === "invoiced" && !isAdmin && (
            <div className="dim mb" style={{ fontSize: 13.5, display: "flex", alignItems: "center", gap: 7, padding: "2px 2px 4px" }}>
              <Icon name="money" size={14} /> {t("jobs.techCashHint")}
            </div>
          )}

          {/* Approved offline (in person / phone / paper)? Record it — locks the
              picked option's price + work order like the online approval.
              Owner/manager only (the record-approval API is). */}
          {isAdmin && (dj.status === "quoted" || dj.status === "accepted") && !dj.client_signature && (
            <button
              className="bo mb"
              onClick={() => setApprovalJob(dj)}
              style={{ width: "100%", padding: "10px", fontFamily: "Oswald", fontSize: 15, letterSpacing: ".3px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}
            >
              <Icon name="checkCircle" size={15} /> {t("jobs.recordApprovalBtn")}
            </button>
          )}

          {/* Message the customer — opt-in, status-aware text, editable before send.
              Not on an admin's quoted job: Send quote / Follow up above IS it. */}
          {(dj.client || dj.customer_id) && !(onEditJob && dj.status === "quoted") && (
            <button
              className="bo mb"
              onClick={() => messageCustomer(dj)}
              style={{ width: "100%", padding: "10px", fontFamily: "Oswald", fontSize: 15, letterSpacing: ".3px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}
            >
              <Icon name="send" size={15} /> {t("jobs.messageCustomer")}
            </button>
          )}
          {sendStrip && sendStrip.jobId === dj.id && (
            <SendSheet
              title={sendStrip.title}
              subject={sendStrip.subject}
              message={sendStrip.recipients[0]?.message || ""}
              recipients={sendStrip.recipients}
              tierOptions={sendStrip.tierOptions}
              tierStart={sendStrip.tierStart}
              onClose={() => setSendStrip(null)}
              onSent={(via, to, tier) => {
                // What the client was sent: one tier, or all (null) — the
                // customer page + approval follow it (quote-blob readSentTier).
                if (sendStrip.tierOptions && sendStrip.recipients[to]?.pick === "client") {
                  const sent = sentTierValue(tier as SendTierKey | null);
                  void patchBlob(sendStrip.jobId, { sentTier: sent });
                  // The job card + invoice follow the tier that was sent.
                  const rowPatch = sendRowPatch(dj, sent);
                  if (rowPatch) {
                    const id = sendStrip.jobId;
                    useStore.setState((st) => ({ jobs: st.jobs.map((x) => (x.id === id ? { ...x, ...rowPatch } : x)) }));
                    void db.patch("jobs", id, rowPatch);
                  }
                }
                // Sending to the TENANT never counts as sending the quote /
                // invoice to the customer — quote_sent_at and complete→invoiced
                // only fire for the paying client. Copy is quiet (SendSheet
                // already said "copied").
                if (sendStrip.recipients[to]?.pick === "client") markSent(sendStrip.jobId, sendStrip.kind, via === "copy");
              }}
            />
          )}

          {/* What this job covers — the summary paragraph (job-summary.ts), so
              nobody has to open the quote to see the scope. A lead without a
              quote shows its request card below instead. */}
          {djSummary.source !== "none" && !(djSummary.source === "lead" && djLead) && (
            <div className="section">
              <div className="seclabel" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Icon name="doc" size={13} /> {t("jobs.summaryTitle")}
                {djSummary.source === "edited" && <span className="dim" style={{ fontSize: 11, textTransform: "none", letterSpacing: 0 }}>· {t("jobs.summaryEdited")}</span>}
                {isAdmin && (
                  <button
                    type="button"
                    className="bo"
                    onClick={() => setSummarySheet({ jobId: dj.id, short: djSummary.short, long: djSummary.long })}
                    style={{ marginLeft: "auto", fontSize: 12, padding: "3px 9px", display: "inline-flex", alignItems: "center", gap: 4 }}
                  >
                    <Icon name="edit" size={12} /> {t("jobs.summaryEdit")}
                  </button>
                )}
              </div>
              <div style={{ fontSize: 15, lineHeight: 1.45, whiteSpace: "pre-wrap", paddingBottom: 4 }}>{djSummary.long || djSummary.short}</div>
              {djSummary.stale && isAdmin && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13, color: "var(--color-warning)", padding: "4px 0" }}>
                  <Icon name="warn" size={13} /> {t("jobs.summaryStale")}
                  <button
                    type="button"
                    className="bo"
                    onClick={() => { void patchBlob(dj.id, { summaryEdit: null }); }}
                    style={{ fontSize: 12, padding: "3px 9px" }}
                  >
                    {t("jobs.summaryUseNew")}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Lead context — the prospect's request + photos (lead jobs only) */}
          {djLead && (djLead.description || djLead.photos.length > 0) && (
            <div className="section" style={{ borderLeft: "3px solid #ff3d6e" }}>
              <div className="seclabel" style={{ color: "#ff3d6e", borderBottom: "none", marginBottom: 0 }}>
                <Icon name="star" size={13} /> {t("jobs.requestFromProspect")}
              </div>
              {djLead.description && (
                <div style={{ fontSize: 15, whiteSpace: "pre-wrap", padding: djLead.photos.length ? "0 0 8px" : "0 0 4px" }}>
                  {djLead.description}
                </div>
              )}
              {djLead.photos.length > 0 && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(70px, 1fr))", gap: 6, paddingBottom: 4 }}>
                  {djLead.photos.map((url, i) => (
                    <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                      <img src={url} alt="" style={{ width: "100%", height: 70, objectFit: "cover", borderRadius: 6, border: "1px solid var(--color-border-dark)" }} />
                    </a>
                  ))}
                </div>
              )}
              {djLead.smsConsent !== null && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: djLead.smsConsent ? "var(--color-success)" : "var(--color-dim)", paddingBottom: 4 }}>
                  <Icon name={djLead.smsConsent ? "check" : "phone"} size={13} />
                  {djLead.smsConsent ? t("jobs.smsConsentYes") : t("jobs.smsConsentNo")}
                </div>
              )}
            </div>
          )}

          {/* Properties */}
          <div className="section">
            <div className="seclabel"><Icon name="settings" size={13} /> {t("jobs.properties")}</div>
            <div className="drow">
              <span className="l">{t("jobs.trade")}</span>
              <div style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 9px", borderRadius: 99, background: pillBg, border: `1px solid ${pillBorder}` }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>{dj.trade || t("jobs.none")}</span>
                <Icon name="expand" size={12} color="var(--color-dim)" />
                <select
                  value={dj.trade || ""}
                  onChange={async (e) => { await db.patch("jobs", dj.id, { trade: e.target.value }); loadAll(); }}
                  aria-label={t("jobs.trade")}
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", WebkitAppearance: "none", appearance: "none" }}
                >
                  <option value="">{t("jobs.none")}</option>
                  <option value="Plumbing">Plumbing</option>
                  <option value="Electrical">Electrical</option>
                  <option value="Carpentry">Carpentry</option>
                  <option value="HVAC">HVAC</option>
                  <option value="Painting">Painting</option>
                  <option value="Flooring">Flooring</option>
                  <option value="General">General</option>
                </select>
              </div>
            </div>
            <div className="drow">
              <span className="l">{t("jobs.requestedTech")}</span>
              <div style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 9px", borderRadius: 99, background: pillBg, border: `1px solid ${pillBorder}` }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>{dj.requested_tech || t("jobs.anyone")}</span>
                <Icon name="expand" size={12} color="var(--color-dim)" />
                <select
                  value={dj.requested_tech || ""}
                  aria-label={t("jobs.requestedTech")}
                  onChange={async (e) => {
                    const techName = e.target.value;
                    const prev = dj.requested_tech || "";
                    await db.patch("jobs", dj.id, { requested_tech: techName });
                    loadAll();
                    // Notify the newly-assigned tech. Skip clears ("Anyone"),
                    // re-selecting the same tech, and self-assignment. Fire-and-
                    // forget — the assignment itself already succeeded above.
                    if (techName && techName !== prev) {
                      const tech = profiles.find((p) => p.name === techName);
                      const orgId = user.org_id || org?.id;
                      if (tech && orgId && tech.id !== user.id) {
                        apiFetch("/api/notify", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ type: "job_assigned", orgId, jobId: dj.id, recipientId: tech.id, techName, actorId: user.id }),
                        }).catch(() => { /* non-blocking */ });
                      }
                    }
                  }}
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", WebkitAppearance: "none", appearance: "none" }}
                >
                  <option value="">{t("jobs.anyone")}</option>
                  {profiles.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                </select>
              </div>
            </div>
            {/* Closest crew by today's GPS stamps — dispatch the nearest tech. */}
            <ClosestTechHint job={dj} />
            <div className="drow">
              <span className="l">{t("jobs.created")}</span>
              <span className="v">{dj.job_date || (dj.created_at ? dj.created_at.slice(0, 10) : "—")}</span>
            </div>
            {/* Resident (tenant) contact — review requests go HERE when set,
                so a PM client isn't asked to review every work order. Saved
                on the rooms blob (residentName/Phone/Email); AppFolio
                imports pre-fill via tenantName/tenantPhone (lib/resident). */}
            {(() => {
              // Saved fields, else the tenant written into the work-order text.
              const res = residentOnJob(dj.rooms);
              const shown = { residentName: res.name, residentPhone: res.phone, residentEmail: res.email };
              const saveResident = (field: "residentName" | "residentPhone" | "residentEmail", val: string) => {
                if (val === shown[field]) return; // unchanged
                // Clearing a value read from the text saves it EMPTY, so it stays cleared.
                return patchBlob(dj.id, { [field]: val }).then((r) => { if (r.ok && r.changed) void loadAll(); });
              };
              // One tap puts what was read from the text on file (reviews and
              // automatic texts only ever use saved details).
              const keepRead = () => patchBlob(dj.id, (b) => ({
                ...(typeof b.residentName !== "string" && res.name ? { residentName: res.name } : {}),
                ...(typeof b.residentPhone !== "string" && res.phone ? { residentPhone: res.phone } : {}),
                ...(typeof b.residentEmail !== "string" && res.email ? { residentEmail: res.email } : {}),
              })).then((r) => { if (r.ok && r.changed) void loadAll(); });
              const inputStyle = { flex: 1, maxWidth: 180, textAlign: "right" as const, background: "transparent", border: "none", borderBottom: "1px dashed var(--color-border-dark, #2a2a3e)", padding: "2px 4px", fontSize: 14, color: "inherit" };
              return (
                <>
                  <div className="drow">
                    <span className="l">{t("jobs.resident")}</span>
                    <input key={`rn-${dj.id}`} defaultValue={res.name} placeholder="—" aria-label={t("jobs.resident")}
                      onBlur={(e) => saveResident("residentName", e.target.value.trim())} style={inputStyle} />
                  </div>
                  <div className="drow">
                    <span className="l">{t("jobs.residentPhone")}</span>
                    <input key={`rp-${dj.id}`} type="tel" defaultValue={res.phone} placeholder="—" aria-label={t("jobs.residentPhone")}
                      onBlur={(e) => saveResident("residentPhone", e.target.value.trim())} style={inputStyle} />
                  </div>
                  <div className="drow">
                    <span className="l">{t("jobs.residentEmail")}</span>
                    <input key={`re-${dj.id}`} type="email" defaultValue={res.email} placeholder="—" aria-label={t("jobs.residentEmail")}
                      onBlur={(e) => saveResident("residentEmail", e.target.value.trim())} style={inputStyle} />
                  </div>
                  {res.fromText && (
                    <div className="drow" style={{ alignItems: "center", gap: 8 }}>
                      <span className="dim" style={{ fontSize: 14, lineHeight: 1.4, flex: 1 }}>{t("jobs.residentRead")}</span>
                      <button className="bo" onClick={() => void keepRead()} style={{ fontSize: 14, padding: "6px 12px", flexShrink: 0 }}>{t("jobs.residentKeep")}</button>
                    </div>
                  )}
                  {/* The resident's OWN yes to automatic texts (reminders, review
                      requests). The customer's consent never covers them. Tied
                      to the number on file (lib/sms-consent residentTextConsent). */}
                  {(() => {
                    const rc = residentSmsConsentOf(dj.rooms);
                    const on = residentTextConsent(dj.rooms, res.phone);
                    const setResidentConsent = (granted: boolean) => {
                      const entry = {
                        granted,
                        at: new Date().toISOString(),
                        source: granted ? "recorded by owner" : "turned off by owner",
                        by: user.name || "",
                        phone: res.phone,
                      };
                      void patchBlob(dj.id, (b) => {
                        const next = nextCustomerSmsConsent(b.residentSmsConsent, entry, "set");
                        return next ? { residentSmsConsent: next } : {};
                      }).then((r) => { if (r.ok && r.changed) void loadAll(); });
                    };
                    return (
                      <label className="drow" style={{ cursor: isAdmin && res.phone ? "pointer" : "default", opacity: res.phone ? 1 : 0.5 }}>
                        <span className="l">{t("consent.residentLabel")}</span>
                        <span className="v" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          {on && rc?.at && <span className="dim" style={{ fontSize: 12 }}>{new Date(rc.at).toLocaleDateString()}</span>}
                          <input type="checkbox" checked={on} disabled={!isAdmin || !res.phone}
                            onChange={(e) => setResidentConsent(e.target.checked)} style={{ width: 20, height: 20 }} />
                        </span>
                      </label>
                    );
                  })()}
                  <div className="dim" style={{ fontSize: 12, padding: "2px 0 4px" }}>{t("jobs.residentHint")}</div>
                </>
              );
            })()}
          </div>

          {/* Equipment — link this job to a serviced unit so completion stamps its history.
              Only shown when the customer/property already has equipment on file (added in CustomerDetail). */}
          {(() => {
            const jobEquip = equipment.filter((e) =>
              (dj.customer_id && e.customer_id === dj.customer_id) ||
              (!!dj.property && !!e.property && e.property === dj.property)
            );
            if (jobEquip.length === 0) return null;
            const KL: Record<string, string> = { hvac: "HVAC / AC", furnace: "Furnace", water_heater: "Water heater", panel: "Electrical panel", other: "Equipment" };
            const kindLabel = (k?: string) => KL[k || ""] || k || "Equipment";
            const unitLabel = (e: typeof jobEquip[number]) => `${kindLabel(e.kind)}${e.make || e.model ? ` — ${[e.make, e.model].filter(Boolean).join(" ")}` : ""}`;
            const linked = jobEquip.find((e) => e.id === dj.equipment_id);
            return (
              <div className="section">
                <div className="seclabel"><Icon name="settings" size={13} /> Equipment</div>
                <div className="drow">
                  <span className="l">Serviced unit</span>
                  <div style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 9px", borderRadius: 99, background: pillBg, border: `1px solid ${pillBorder}` }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{linked ? unitLabel(linked) : "None"}</span>
                    <Icon name="expand" size={12} color="var(--color-dim)" />
                    <select
                      value={dj.equipment_id || ""}
                      aria-label="Serviced unit"
                      onChange={async (e) => { await db.patch("jobs", dj.id, { equipment_id: e.target.value || null }); loadAll(); }}
                      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", WebkitAppearance: "none", appearance: "none" }}
                    >
                      <option value="">None</option>
                      {jobEquip.map((e) => <option key={e.id} value={e.id}>{unitLabel(e)}{e.serial ? ` (S/N ${e.serial})` : ""}</option>)}
                    </select>
                  </div>
                </div>
                {linked?.last_service_at && (
                  <div className="drow"><span className="l">Last serviced</span><span className="v">{new Date(linked.last_service_at).toLocaleDateString()}</span></div>
                )}
              </div>
            );
          })()}

          {/* Flip project — link this job to one of the org's own flips so its
              receipts + hours roll into that flip's budget vs actual. Owner/manager
              only, and only once a flip exists (crew get no flip_projects rows). */}
          {isAdmin && flipProjects.length > 0 && (() => {
            const linked = flipProjects.find((f) => f.id === dj.flip_project_id);
            return (
              <div className="section">
                <div className="seclabel"><Icon name="trending" size={13} /> {t("flip.title")}</div>
                <div className="drow">
                  <span className="l">{t("flip.jobLink")}</span>
                  <div style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 9px", borderRadius: 99, background: pillBg, border: `1px solid ${linked ? "var(--flip-gold)" : pillBorder}`, maxWidth: "60%" }}>
                    <span style={{ fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{linked ? linked.address : t("flip.jobLinkNone")}</span>
                    <Icon name="expand" size={12} color="var(--color-dim)" />
                    <select
                      value={dj.flip_project_id || ""}
                      aria-label={t("flip.jobLink")}
                      onChange={async (e) => { await db.patch("jobs", dj.id, { flip_project_id: e.target.value || null }); loadAll(); }}
                      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", WebkitAppearance: "none", appearance: "none" }}
                    >
                      <option value="">{t("flip.jobLinkNone")}</option>
                      {flipProjects.map((f) => <option key={f.id} value={f.id}>{f.address}</option>)}
                    </select>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Notes */}
          <div className="section">
            <div className="seclabel"><Icon name="edit" size={13} /> {t("common.notes")}</div>
            <div style={{ paddingTop: 6 }}>
              <JobNotesInput job={dj} />
            </div>
          </div>

          {/* Money */}
          <div className="section">
            <div className="seclabel"><Icon name="money" size={13} /> {t("jobs.money")}</div>
            <div className="drow">
              <span className="l">{t("jobs.quoteTotal")}</span>
              <span className="v" style={{ fontFamily: "Oswald", fontSize: 16, color: "var(--color-money)" }}>
                {(() => {
                  const m = jobMoney(dj);
                  return m.state === "none" ? t("jobs.noQuoteYet") : m.state === "draft" ? `$${m.total.toFixed(0)} · ${t("jobs.draftTag")}` : `$${m.total.toFixed(0)}`;
                })()}
                {onEditJob && (
                  <button onClick={() => onEditJob(dj.id)} title={t("jobs.editQuote")} style={{ background: "transparent", border: "none", color: "var(--color-primary)", cursor: "pointer", padding: 0, marginLeft: 6, display: "inline-flex", alignItems: "center" }}>
                    <Icon name="edit" size={13} />
                  </button>
                )}
              </span>
            </div>
            {/* Partial payments — a deposit shows here without the job being
                marked paid. Balance due is what the Pay/Invoice buttons charge. */}
            {((dj.amount_paid || 0) > 0 || balanceOf(dj).clearing > 0) && (() => {
              const { paid, clearing, due } = balanceOf(dj);
              return (
                <>
                  {paid > 0 && (
                    <div className="drow">
                      <span className="l" style={{ textTransform: "capitalize" }}>{t("jobs.alreadyPaid")}</span>
                      <span className="v" style={{ fontFamily: "Oswald", fontSize: 15, color: "var(--color-money)" }}>${paid.toFixed(2)}</span>
                    </div>
                  )}
                  {clearing > 0 && (
                    <div className="drow">
                      <span className="l">{t("jobs.bankClearing")}</span>
                      <span className="v" style={{ fontFamily: "Oswald", fontSize: 15, color: "var(--color-money)" }}>${clearing.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="drow">
                    <span className="l" style={{ textTransform: "capitalize" }}>{t("jobs.balanceDue")}</span>
                    <span className="v" style={{ fontFamily: "Oswald", fontSize: 15, color: due > 0 ? "var(--color-warning)" : "var(--color-money)" }}>${due.toFixed(2)}</span>
                  </div>
                </>
              );
            })()}
            {(() => {
              const labor = getJobLabor(dj);
              // An unsaved AI draft shows ITS numbers; no quote at all shows
              // dashes, never "$0 labor / $0 materials" (lib/quote-totals).
              const money = jobMoney(dj);
              const quoted = money.hrs || 0;
              const variancePct = quoted > 0 ? ((labor.totalHrs - quoted) / quoted) * 100 : 0;
              const overBudget = labor.totalHrs > quoted && quoted > 0;
              const underBudget = quoted > 0 && labor.totalHrs > 0 && labor.totalHrs <= quoted;
              return (
                <>
                <div style={{ display: "flex", gap: 6, paddingTop: 8 }}>
                  <div style={{ flex: 1, textAlign: "center", padding: 6, borderRadius: 6, background: darkMode ? "#1a1a28" : "#f5f5f8" }}>
                    <div className="sl">{t("qf.labor")}</div>
                    <div style={{ fontFamily: "Oswald", color: "var(--color-primary)", fontSize: 16 }}>{money.labor === null ? "—" : `$${money.labor.toFixed(0)}`}</div>
                  </div>
                  <div style={{ flex: 1, textAlign: "center", padding: 6, borderRadius: 6, background: darkMode ? "#1a1a28" : "#f5f5f8" }}>
                    <div className="sl">{t("qf.materials")}</div>
                    <div style={{ fontFamily: "Oswald", color: "var(--color-warning)", fontSize: 16 }}>{money.mat === null ? "—" : `$${money.mat.toFixed(0)}`}</div>
                  </div>
                  <div style={{ flex: 1, textAlign: "center", padding: 6, borderRadius: 6, background: darkMode ? "#1a1a28" : "#f5f5f8" }}>
                    <div className="sl">{t("common.hours")}</div>
                    <div style={{ fontFamily: "Oswald", color: "var(--color-highlight)", fontSize: 16 }}>{quoted.toFixed(1)}</div>
                    {labor.totalHrs > 0 && (
                      <div
                        style={{ fontSize: 11, marginTop: 2, color: overBudget ? "var(--color-accent-red)" : underBudget ? "var(--color-success)" : "#888", fontFamily: "Oswald" }}
                        title={t("jobs.actualHoursLogged")}
                      >
                        {formatHours(labor.totalHrs)} {t("jobs.actual")}{quoted > 0 && ` (${variancePct >= 0 ? "+" : ""}${variancePct.toFixed(0)}%)`}
                      </div>
                    )}
                  </div>
                </div>
                {money.state === "quote" && (
                  <JobMarginBars m={marginOf(dj, { hrs: labor.recoveredHrs, cost: labor.recoveredCost })} showMoney={isAdmin} />
                )}
                {labor.byPerson.length > 0 && (
                  <div style={{ paddingTop: 10 }}>
                    <div className="sl" style={{ marginBottom: 5 }}>{t("jobs.timeLogged")}</div>
                    {labor.byPerson.map((p, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13.5, padding: "3px 0" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <Icon name="worker" size={13} color="var(--color-dim)" />
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                        </span>
                        <span style={{ fontFamily: "Oswald", flexShrink: 0, marginLeft: 8, color: "var(--color-highlight)" }}>{formatHours(p.hrs)}</span>
                      </div>
                    ))}
                  </div>
                )}
                </>
              );
            })()}
            <ChangeOrders job={dj} isAdmin={isAdmin} userName={user.name || ""} onSend={(co) => void sendChangeOrderMsg(dj, co)} />
            {(dj.status === "complete" || dj.status === "invoiced" || dj.status === "paid") && (() => {
              const { due: balanceDue } = balanceOf(dj);
              const btn = { fontSize: 14, padding: "8px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 } as const;
              return (
              <>
              {([["before", "invoiceBeforePhotos", "jobs.invoiceBeforePhotos"], ["after", "invoiceAfterPhotos", "jobs.invoiceAfterPhotos"]] as const).map(([type, key, label]) => {
                const n = jobPhotosOf(dj, type).length;
                if (!n) return null;
                const on = jobRoomsOf(dj)[key] === true;
                return (
                  <label key={key} style={{ display: "flex", alignItems: "center", gap: 10, paddingTop: 10, fontSize: 14, cursor: "pointer" }}>
                    <input type="checkbox" checked={on} onChange={(e) => setInvoicePhotos(dj, key, e.target.checked)} style={{ width: 18, height: 18, accentColor: "var(--color-success)" }} />
                    <span style={{ flex: 1 }}>{t(label).replace("{n}", String(n))}</span>
                  </label>
                );
              })}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 7, paddingTop: 8 }}>
                {/* Printing is just a PDF — it no longer marks the job invoiced. */}
                <button className="bo" onClick={() => generateInvoice(dj)} style={btn}>
                  <Icon name="receipt" size={14} /> {t("jobs.invoicePdf")}
                </button>
                {/* Complete → Send invoice is the CTA above, so not repeated
                    here; once invoiced it becomes a reminder. */}
                {dj.status !== "paid" && dj.status !== "complete" && balanceDue > 0 && (
                  <button className="bo" onClick={() => { void sendInvoice(dj); }} style={btn}>
                    <Icon name="send" size={14} /> {dj.status === "invoiced" ? t("jobs.sendReminder") : t("jobs.sendInvoice")}
                  </button>
                )}
                {dj.status !== "paid" && balanceDue > 0 && cardsOnline(org) && (
                  <button
                    className="bo"
                    onClick={async () => {
                      try {
                        // A Creed /pay link, not a raw Stripe Checkout URL: a
                        // Stripe URL died after 24 h and froze the amount, and
                        // a copied one stayed payable next to the customer's
                        // own page (double charge). /pay makes a fresh checkout
                        // for the live balance each time it's opened (app/pay).
                        const statusUrl = await getStatusLink(dj.id);
                        const url = statusUrl.replace("/status?", "/pay?");
                        // Baseline = the server's paid-to-date NOW, not the
                        // render-time copy (up to 15s old) — otherwise a
                        // deposit that landed meanwhile would flip the QR to
                        // "Payment received" before the customer scans it.
                        await loadAll().catch(() => { /* keep the render-time value */ });
                        const fresh = useStore.getState().jobs.find((x) => x.id === dj.id);
                        // Show what checkout will charge (it bills the live balance).
                        const freshDue = fresh ? balanceOf(fresh).due : balanceDue;
                        setPayQR({ url, jobId: dj.id, amount: freshDue, startPaid: Number(fresh?.amount_paid ?? dj.amount_paid) || 0 });
                      } catch { useStore.getState().showToast(t("jobs.failedCreatePayment"), "error"); }
                    }}
                    style={btn}
                  >
                    <Icon name="qr" size={14} /> {t("jobs.collectNow")}
                  </button>
                )}
                {/* Card on file: owner/manager, switch on, a saved card on the job's customer. */}
                {(() => {
                  const cust = dj.customer_id ? customers.find((c) => c.id === dj.customer_id) : undefined;
                  if (!isAdmin || !org?.card_on_file_enabled || !stripeExtras(org) || !cust?.card_last4) return null;
                  if (dj.status === "paid" || balanceDue <= 0) return null;
                  return (
                    <button className="bo" disabled={cardBusy} onClick={() => { void chargeSavedCard(dj, cust, balanceDue); }} style={btn}>
                      <Icon name="pay" size={14} /> {t("jobs.chargeCard").replace("{card}", savedCardLabel(cust.card_brand, cust.card_last4))}
                    </button>
                  );
                })()}
                {/* Owner/manager only; when invoiced it's already the CTA. */}
                {isAdmin && dj.status !== "paid" && dj.status !== "invoiced" && balanceDue > 0 && (
                  <button className="bg" onClick={() => openRecordPay(dj)} style={btn}>
                    <Icon name="check" size={14} /> {t("jobs.recordPayment")}
                  </button>
                )}
              </div>
              {(() => {
                const cust = dj.customer_id ? customers.find((c) => c.id === dj.customer_id) : undefined;
                if (!isAdmin || !org?.card_on_file_enabled || !cust?.card_last4) return null;
                return (
                  <div className="dim" style={{ fontSize: 12.5, paddingTop: 8, display: "flex", alignItems: "center", gap: 6 }}>
                    <Icon name="pay" size={12} /> {savedCardLabel(cust.card_brand, cust.card_last4)}{cust.card_exp ? ` · ${cust.card_exp}` : ""}
                    <span onClick={() => { void removeSavedCard(cust); }} style={{ marginLeft: "auto", cursor: "pointer", textDecoration: "underline" }}>{t("jobs.removeCard")}</span>
                  </div>
                );
              })()}
              {/* Dejavoo card payments on this job, each with Refund (owner/manager). */}
              {isAdmin && (dj.amount_paid || 0) > 0 && <DejavooPayments jobId={dj.id} onChanged={() => { void loadAll(); }} />}
              {dj.status !== "paid" && balanceDue > 0 && !cardsOnline(org) && user.role === "owner" && openOps && (
                <div onClick={() => openOps("billing")} className="dim" style={{ fontSize: 13, paddingTop: 8, cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}>
                  <Icon name="money" size={13} /> {t("jobs.connectStripeHint")} <Icon name="next" size={13} />
                </div>
              )}
              </>
              );
            })()}
          </div>

          {/* Texts: this job's conversations on the business number (none = nothing shown) */}
          {openTexts && <TextsCard jobId={dj.id} variant="section" onOpen={openTexts} />}

          {/* Photos — add one right here with Work mode's Before / Work / After
              picker (same tags, same upload path); X removes (owner/manager). */}
          <JobPhotos
            key={`ph-${dj.id}`}
            jobId={dj.id}
            rooms={dj.rooms}
            status={dj.status}
            onRemove={isAdmin ? (url) => void removeJobPhoto(dj.id, url) : undefined}
            onView={setViewPhoto}
          />

          {/* Work */}
          <div className="section">
            <div className="seclabel"><Icon name="list" size={13} /> {t("nav.work")}</div>
            {onEditJob && (
              <div className="linkrow" onClick={() => onEditJob(dj.id)}>
                <span className="lf"><span className="ic"><Icon name="edit" size={15} /></span> {t("jobs.editQuote")}</span>
                <Icon name="next" size={15} style={{ color: "var(--color-dim)" }} />
              </div>
            )}
            <div className="linkrow" onClick={() => setSubScreen({ id: dj.id, kind: "workorder" })}>
              <span className="lf"><span className="ic"><Icon name="list" size={15} /></span> {t("jobs.workOrder")}</span>
              <Icon name="next" size={15} style={{ color: "var(--color-dim)" }} />
            </div>
            <div className="linkrow" onClick={() => setSubScreen({ id: dj.id, kind: "receipts" })}>
              <span className="lf"><span className="ic" style={{ color: "var(--color-warning)" }}><Icon name="receipt" size={15} /></span> {t("jobs.receiptsAndPhotos")}</span>
              <Icon name="next" size={15} style={{ color: "var(--color-dim)" }} />
            </div>
            <div className="linkrow" onClick={() => setSubScreen({ id: dj.id, kind: "timeline" })}>
              <span className="lf"><span className="ic"><Icon name="time" size={15} /></span> {t("jobs.timeline")}</span>
              <Icon name="next" size={15} style={{ color: "var(--color-dim)" }} />
            </div>
          </div>

          {/* Manage */}
          <div className="section">
            <div className="seclabel"><Icon name="settings" size={13} /> {t("jobs.manage")}</div>
            <div className="linkrow" onClick={() => setRecurringFrom(dj)}>
              <span className="lf"><span className="ic"><Icon name="refresh" size={15} /></span> {t("jobs.makeRecurring")}</span>
              <Icon name="next" size={15} style={{ color: "var(--color-dim)" }} />
            </div>
            {(dj.status === "complete" || dj.status === "invoiced" || (dj.status === "paid" && cta?.icon !== "star")) && (
              <div style={{ paddingTop: 8 }}>
                <button
                  className="bo"
                  onClick={() => setReviewJob(dj)}
                  style={{ width: "100%", fontSize: 14, padding: "8px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, color: dj.review_requested_at ? "#888" : "var(--color-highlight)" }}
                >
                  <Icon name={dj.review_requested_at ? "mail" : "star"} size={13} /> {dj.review_requested_at ? t("jobs.reviewSent") : t("jobs.requestReview")}
                </button>
              </div>
            )}
            {(dj.status === "scheduled" || dj.status === "active" || dj.status === "complete") && (
              <div style={{ paddingTop: 8 }}>
                <SmsNotifyButtons jobId={dj.id} variant="grid" />
              </div>
            )}
            {dj.status === "paid" && (() => {
              const rrows = reviewRequests
                .filter((r) => r.job_id === dj.id)
                .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
              const rr = rrows[0];
              const automationOn = org?.review_request_enabled !== false;
              let label: string;
              let color: string;
              let icon: "star" | "mail" | "info" = "star";
              if (rr?.status === "scheduled") {
                const hoursOut = Math.max(0, Math.round((new Date(rr.scheduled_for).getTime() - Date.now()) / 3600 / 1000));
                label = hoursOut <= 0 ? t("jobs.reviewQueued") : `${t("jobs.reviewScheduledIn")} ${hoursOut}h`;
                color = "var(--color-highlight)"; icon = "star";
              } else if (rr?.status === "sent") {
                label = `${t("jobs.reviewSentOn")} ${rr.sent_at ? new Date(rr.sent_at).toLocaleDateString() : "—"}`;
                color = "var(--color-success)"; icon = "mail";
              } else if (rr?.status === "failed") {
                label = `${t("jobs.reviewFailed")}${rr.error ? `: ${rr.error}` : ""}`;
                color = "var(--color-accent-red)"; icon = "info";
              } else if (rr?.status === "cancelled") {
                label = t("jobs.reviewCancelled"); color = "#888"; icon = "mail";
              } else if (!automationOn) {
                label = t("jobs.reviewOff"); color = "#888"; icon = "info";
              } else { return null; }
              return (
                <div
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, padding: "4px 8px", borderRadius: 6, background: darkMode ? "#0f0f18" : "#f5f5f8", color, marginTop: 8, fontFamily: "Oswald", letterSpacing: ".02em" }}
                  title={rr?.error || label}
                >
                  <Icon name={icon} size={12} color={color} />
                  {label}
                </div>
              );
            })()}
            <div style={{ display: "flex", gap: 7, paddingTop: 8 }}>
              {!dj.archived ? (
                <button
                  className="bo"
                  onClick={() => { void archiveJob(dj); }}
                  style={{ flex: 1, fontSize: 14, padding: "8px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                >
                  <Icon name="package" size={14} /> {t("jobs.archive")}
                </button>
              ) : (
                <button
                  className="bo"
                  onClick={async () => {
                    if (!(await db.patch("jobs", dj.id, { archived: false, archived_at: null }))) return;
                    await loadAll();
                    useStore.getState().showToast(t("jobs.restoredToast"), "success");
                  }}
                  style={{ flex: 1, fontSize: 14, padding: "8px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                >
                  <Icon name="refresh" size={14} /> {t("jobs.restore")}
                </button>
              )}
              {/* Quiet outline, red text — Archive is the everyday choice;
                  Delete is permanent. */}
              <button
                className="bo"
                onClick={() => deleteJob(dj.id)}
                style={{ flex: 1, fontSize: 14, padding: "8px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, color: "var(--color-accent-red)" }}
              >
                <Icon name="delete" size={14} /> {t("common.delete")}
              </button>
            </div>
          </div>
        </>
      );
  })();

  // ── PHASE 3: Work-order / Receipts sub-screens ──────────────
  // Opened from the detail's Work section. Rendered ahead of the detail
  // so Back (setSubScreen(null)) returns to the detail, which is still
  // mounted via detailJobId.
  type WOItem = { room: string; detail: string; action: string; pri: string; hrs: number; done: boolean };
  const subScreenJsx = (() => {
    if (!subScreen) return null;
    const sj = jobs.find((x) => x.id === subScreen.id);
    if (!sj) return null;
    const sjReceipts = receiptsForJob(sj, receipts);
    return (
      <>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <button className="bo" onClick={() => setSubScreen(null)} style={{ fontSize: 14, padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Icon name="back" size={15} /> {t("jobs.jobBack")}
          </button>
          <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 19, letterSpacing: ".5px" }}>
            {subScreen.kind === "workorder" ? t("jobs.workOrderUpper") : subScreen.kind === "timeline" ? t("jobs.timelineUpper") : t("jobs.receiptsUpper")}
          </div>
          <span style={{ width: 56 }} />
        </div>
        <div className="dim" style={{ fontSize: 13.5, marginBottom: 11 }}>{sj.property}</div>

        {subScreen.kind === "workorder" && (() => {
          const jobData: Record<string, unknown> = readBlob(sj.rooms);
          const workOrder: WOItem[] = Array.isArray(jobData.workOrder) ? (jobData.workOrder as WOItem[]) : [];
          if (!workOrder.length) {
            return (
              <div className="section">
                <div style={{ fontSize: 14, color: "var(--color-dim)", padding: "12px 0", textAlign: "center" }}>
                  {t("jobs.noWorkOrderItems")}
                </div>
              </div>
            );
          }
          const done = workOrder.filter((w) => w.done).length;
          const total = workOrder.length;
          return (
            <div>
              <div style={{ height: 7, background: "var(--color-card-dark-3)", borderRadius: 5, marginBottom: 4 }}>
                <div style={{ height: 7, background: "var(--color-success)", borderRadius: 5, width: `${(done / total) * 100}%`, transition: "width 0.3s" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, color: "var(--color-dim)", marginBottom: 11 }}>
                <span>{t("jobs.progress")}</span><span>{done} / {total} {t("jobs.doneLower")}</span>
              </div>
              {workOrder.map((w, wi) => (
                <div
                  key={wi}
                  onClick={() => {
                    const targetKey = woStableKey(w);
                    const nextDone = !w.done;
                    // Optimistic: flip the box in the local store in the same
                    // frame — the old flow waited on the network patch plus a
                    // full loadAll() before rendering the check (the lag).
                    // The 15s poll reconciles if the write below ever fails.
                    const { jobs: allJobs } = useStore.getState();
                    useStore.setState({
                      jobs: allJobs.map((x) => {
                        if (x.id !== sj.id) return x;
                        try {
                          const d = (typeof x.rooms === "string" ? JSON.parse(x.rooms) : (x.rooms || {})) as Record<string, unknown>;
                          const wo: WOItem[] = Array.isArray(d.workOrder) ? [...(d.workOrder as WOItem[])] : [];
                          const mi = wo.findIndex((y) => woStableKey(y) === targetKey);
                          if (mi < 0) return x;
                          wo[mi] = { ...wo[mi], done: nextDone };
                          return { ...x, rooms: JSON.stringify({ ...d, workOrder: wo }) };
                        } catch { return x; }
                      }),
                    });
                    // Durable: queued first, then synced against the job's
                    // current server blob (replays on reconnect when offline).
                    enqueueWoToggle(sj.id, targetKey, nextDone);
                    void flushWoQueue(sj.id).catch((err) => console.warn("[Jobs] work-order sync failed:", err));
                  }}
                  style={{ display: "flex", alignItems: "center", gap: 9, background: "var(--color-card-dark-2)", border: "1px solid var(--color-border-dark)", borderRadius: 12, padding: "9px 10px", marginBottom: 7, cursor: "pointer", opacity: w.done ? 0.6 : 1 }}
                >
                  <span style={{ width: 20, height: 20, borderRadius: 5, flexShrink: 0, border: `2px solid ${w.done ? "var(--color-success)" : "#555"}`, background: w.done ? "var(--color-success)" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, color: "#fff" }}>
                    {w.done && "✓"}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 500, textDecoration: w.done ? "line-through" : "none" }}>
                      <span style={{ fontSize: 11, padding: "1px 5px", borderRadius: 4, marginRight: 5, background: w.pri === "HIGH" ? "#C0000033" : w.pri === "MED" ? "#ff880033" : "#00cc6633", color: w.pri === "HIGH" ? "var(--color-accent-red)" : w.pri === "MED" ? "var(--color-warning)" : "var(--color-success)" }}>{w.pri}</span>
                      <b style={{ color: "var(--color-primary)" }}>{w.room}</b> — {w.detail}
                    </div>
                    {w.action && <div className="dim" style={{ fontSize: 12, marginTop: 1 }}>{w.action}</div>}
                  </div>
                  <span className="dim" style={{ fontSize: 12, flexShrink: 0 }}>{w.hrs}h</span>
                </div>
              ))}
            </div>
          );
        })()}

        {subScreen.kind === "timeline" && (
          <JobTimeline events={buildJobTimeline({
            job: sj,
            shifts: entriesForJob(sj, jobs, timeEntries),
            receipts: sjReceipts,
            // This job's visits; an old row with no job id counts by its address.
            visits: useStore.getState().schedule.filter((v) => (v.job_id ? v.job_id === sj.id : !!sj.property && v.job === sj.property)),
            now: Date.now(),
          })} />
        )}

        {subScreen.kind === "receipts" && (
          <>
            {/* Add receipt — opens the shared scan sheet (multi-page scan →
                review vendor / items / total → save; refunds save negative). */}
            <div className="section">
              <div className="seclabel"><Icon name="camera" size={13} /> {t("jobs.addReceipt")}</div>
              <div style={{ display: "flex", gap: 7, marginTop: 8 }}>
                <button
                  type="button"
                  className="bo"
                  onClick={() => setReceiptCam(sj.id)}
                  style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 14 }}
                >
                  <Icon name="camera" size={15} /> {t("common.takePhoto")}
                </button>
                <button
                  type="button"
                  className="bo"
                  onClick={async () => { const fs = await pickReceiptPhotos(false); if (fs.length) setReceiptSheet({ jobId: sj.id, files: fs }); }}
                  style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 14 }}
                >
                  <Icon name="upload" size={15} /> {t("common.upload")}
                </button>
                <button
                  type="button"
                  className="bo"
                  onClick={() => setReceiptSheet({ jobId: sj.id })}
                  aria-label="Enter a receipt by hand"
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 14, padding: "0 12px" }}
                >
                  <Icon name="edit" size={15} />
                </button>
              </div>
              <div className="dim" style={{ fontSize: 12.5, marginTop: 7, display: "flex", alignItems: "center", gap: 6 }}>
                <Icon name="sparkle" size={13} color="var(--color-primary)" />
                {t("jobs.attachPhotoAutoScan")}
              </div>
            </div>

            {/* Receipt list */}
            <div className="section">
              <div className="seclabel" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Icon name="receipt" size={13} /> {t("jobs.receipts")}</span>
                {sjReceipts.length > 0 && (
                  <span style={{ color: "var(--color-success)", fontFamily: "Oswald", fontSize: 14 }}>
                    ${sjReceipts.reduce((s, r) => s + (r.amount || 0), 0).toFixed(2)} total
                  </span>
                )}
              </div>
              {sjReceipts.length === 0 ? (
                <div style={{ fontSize: 14, color: "var(--color-dim)", padding: "10px 0", textAlign: "center" }}>{t("jobs.noReceipts")}</div>
              ) : (
                sjReceipts.map((r) => {
                  const src = isPrivatePath(r.photo_url) ? signedReceipts[r.photo_url] : r.photo_url;
                  return (
                  <div key={r.id} className="drow">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      {src && (
                        <img src={src} alt="" onClick={() => setViewPhoto(src)} style={{ width: 32, height: 32, borderRadius: 6, objectFit: "cover", cursor: "pointer", flexShrink: 0, border: "1px solid var(--color-border-dark)" }} />
                      )}
                      {/* Tap the receipt (not its photo) to open the item list. */}
                      <span role="button" tabIndex={0} onClick={() => setReceiptOpen(r.id)} style={{ minWidth: 0, cursor: "pointer" }}>
                        <span style={{ fontSize: 14.5, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.note || t("jobs.receiptSingular")}</span>
                        <span className="dim" style={{ fontSize: 12 }}>
                          {r.receipt_date}{r.pages && r.pages.length > 1 ? ` · ${r.pages.length} pages` : ""}
                          {(() => { const n = storedItems(r.items).length; return n ? ` · ${n} ${n === 1 ? t("jobs.receiptItemOne") : t("jobs.receiptItemMany")}` : ""; })()}
                        </span>
                      </span>
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                      <span style={{ color: "var(--color-success)", fontFamily: "Oswald", fontSize: 15 }}>${(r.amount || 0).toFixed(2)}</span>
                      <button
                        onClick={async () => { if (await useStore.getState().showConfirm(t("jobs.deleteReceiptTitle"), t("jobs.deleteReceiptBody"))) { await db.del("receipts", r.id); loadAll(); } }}
                        style={{ background: "none", border: "none", color: "var(--color-accent-red)", fontSize: 15, cursor: "pointer", padding: 0 }}
                      >
                        ✕
                      </button>
                    </span>
                  </div>
                  );
                })
              )}
            </div>

            {/* Job photos — the same section as the job card (JobPhotos):
                Before / Work / After picker, Camera / Upload, X to remove. */}
            <JobPhotos
              key={`ph-${sj.id}`}
              jobId={sj.id}
              rooms={sj.rooms}
              status={sj.status}
              onRemove={isAdmin ? (url) => void removeJobPhoto(sj.id, url) : undefined}
              onView={setViewPhoto}
            />
          </>
        )}
      </>
    );
  })();

  return (
    <div className="fi">
      {subScreenJsx || detailScreen || (
        <>
      <TopBar title={t("nav.jobs")} icon="jobs" color="#ef4444" right={
        <button
          className="bo"
          onClick={() => { setSelectMode((m) => !m); setSelectedIds([]); setBulkStatus(""); }}
          style={{ width: "auto", fontSize: 13.5, padding: "5px 12px", display: "inline-flex", alignItems: "center", gap: 6, ...(selectMode ? { color: "var(--color-primary)", borderColor: "var(--color-primary)" } : {}) }}
        >
          <Icon name={selectMode ? "close" : "checkCircle"} size={14} />
          {selectMode ? t("common.cancel") : t("jobs.select")}
        </button>
      } />

      {/* Website quote requests held as possible spam (owners / managers). */}
      {isAdmin && <HeldLeads onRestored={() => { void loadAll(); }} />}

      {/* Job tabs */}
      {(() => {
        // Inspections live in QuoteForge's "Saved Inspections" cabinet, not here.
        // Archived jobs are filtered out of the work tabs and live in their
        // own tab so cold quotes don't clutter the active workload.
        const activeJobs = jobs.filter((j) => !j.archived && j.status !== "inspection" && !["complete", "invoiced", "paid"].includes(j.status));
        const billingJobs = jobs.filter((j) => !j.archived && (j.status === "complete" || j.status === "invoiced"));
        const paidJobs = jobs.filter((j) => !j.archived && j.status === "paid");
        const archivedJobs = jobs.filter((j) => j.archived);
        const tabs = [
          { id: "active" as const, icon: "hammer", label: t("jobs.active"), count: activeJobs.length, c: "var(--color-primary)" },
          { id: "billing" as const, icon: "receipt", label: t("jobs.billing"), count: billingJobs.length, c: "var(--color-warning)" },
          { id: "paid" as const, icon: "checkCircle", label: t("jobs.paid"), count: paidJobs.length, c: "var(--color-success)" },
          ...(archivedJobs.length > 0
            ? [{ id: "archive" as const, icon: "package", label: t("jobs.archive"), count: archivedJobs.length, c: "#888" }]
            : []),
        ];
        return (
          <div style={{ display: "flex", gap: 3, marginBottom: 12 }}>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => { setJobTab(tab.id); setSelectedIds([]); setQuickFilter(null); }}
                style={{
                  padding: "5px 12px",
                  borderRadius: 6,
                  fontSize: 15,
                  background: jobTab === tab.id ? tab.c : "transparent",
                  color: jobTab === tab.id ? "#fff" : "#888",
                  fontFamily: "Oswald",
                  border: `1px solid ${jobTab === tab.id ? tab.c : darkMode ? "#1e1e2e" : "#ddd"}`,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Icon name={tab.icon} size={14} />
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>
        );
      })()}

      {/* Property / job typeahead — searches across the current tab's
          jobs by property and client. Selecting a suggestion expands
          that job's row and scrolls it into view. */}
      <div style={{ marginBottom: 10 }}>
        <PropertySearch<Job>
          items={jobs.filter((j) =>
            jobTab === "archive" ? j.archived
            : jobTab === "active" ? !j.archived && j.status !== "inspection" && !["complete", "invoiced", "paid"].includes(j.status)
            : jobTab === "billing" ? !j.archived && (j.status === "complete" || j.status === "invoiced")
            : !j.archived && j.status === "paid"
          )}
          getKey={(j) => j.id}
          match={(j) => `${j.property || ""} ${j.client || ""} ${j.trade || ""}`}
          render={(j) => (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                <b>{j.property || t("jobs.noAddress")}</b>
                {j.client && <span className="dim"> · {j.client}</span>}
              </span>
              <span style={{ fontFamily: "Oswald", color: "var(--color-primary)", fontSize: 13, flexShrink: 0 }}>
                {j.status}
              </span>
            </div>
          )}
          onSelect={(j) => setDetailJobId(j.id)}
          onQueryChange={setSearchQuery}
          placeholder={t("jobs.searchJobs")}
        />
      </div>

      {/* Billing tab header — two honest numbers: work done but not billed
          yet, and what invoiced customers still owe after any deposits. */}
      {jobTab === "billing" && jobs.some((j) => !j.archived && (j.status === "complete" || j.status === "invoiced")) && (
        <div className="cd mb" style={{ borderLeft: "3px solid var(--color-warning)", padding: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 18 }}>
              <div>
                <div className="sl">{t("dash.toInvoice")}</div>
                <div style={{ fontSize: 22, fontFamily: "Oswald", fontWeight: 700, color: "var(--color-warning)" }}>
                  ${Math.round(jobs.filter((j) => !j.archived && j.status === "complete").reduce((s, j) => s + (j.total || 0), 0)).toLocaleString()}
                </div>
              </div>
              <div>
                <div className="sl">{t("jobs.awaitingPayment")}</div>
                <div style={{ fontSize: 22, fontFamily: "Oswald", fontWeight: 700, color: statusColor("invoiced") }}>
                  ${Math.round(jobs.filter((j) => !j.archived && j.status === "invoiced").reduce((s, j) => s + balanceOf(j).due, 0)).toLocaleString()}
                </div>
              </div>
            </div>
            {!cardsOnline(org) && user.role === "owner" && (
              <button
                className="bb"
                disabled={connectingStripe}
                onClick={async () => {
                  setConnectingStripe(true);
                  try {
                    const res = await apiFetch("/api/stripe/connect", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        orgId: user.org_id,
                        orgName: org?.name,
                        email: user.email,
                        returnUrl: window.location.origin,
                      }),
                    });
                    if (!res.ok) {
                      // Raw response bodies are for the console, not the owner.
                      const text = await res.text().catch(() => "");
                      console.error("[stripe/connect]", res.status, text);
                      useStore.getState().showToast(t("jobs.couldNotStartStripe"), "error");
                      setConnectingStripe(false);
                      return;
                    }
                    const data = await res.json();
                    if (data.url) {
                      // /api/stripe/connect already saved the account id.
                      window.location.href = data.url;
                    } else {
                      useStore.getState().showToast(t("jobs.errorPrefix") + " " + (data.error || t("jobs.couldNotStartStripe")), "error");
                      setConnectingStripe(false);
                    }
                  } catch (e) {
                    useStore.getState().showToast(
                      t("jobs.failedStartStripe") + " " + (e instanceof Error ? e.message : t("jobs.networkError")),
                      "error",
                    );
                    setConnectingStripe(false);
                  }
                }}
                style={{ fontSize: 14, padding: "5px 10px" }}
              >
                {connectingStripe ? t("jobs.connecting") : `${t("jobs.connectStripe")} →`}
              </button>
            )}
          </div>
        </div>
      )}

      {(() => {
        const baseFiltered = jobTab === "archive"
          ? jobs.filter((j) => j.archived)
          : jobTab === "active"
          ? jobs.filter((j) => !j.archived && j.status !== "inspection" && !["complete", "invoiced", "paid"].includes(j.status))
          : jobTab === "billing"
          ? jobs.filter((j) => !j.archived && (j.status === "complete" || j.status === "invoiced"))
          : jobs.filter((j) => !j.archived && j.status === "paid");
        // Home's Needs-attention tiles open a slice of the tab (quickFilter).
        const quickFiltered = quickFilter ? baseFiltered.filter((j) => quickMatch(j, quickFilter)) : baseFiltered;
        // Apply the typeahead query as an inline filter so the visible
        // list narrows as the user types — keeps the dropdown and the
        // list view in sync.
        const q = searchQuery.toLowerCase();
        const queryFiltered = q
          ? quickFiltered.filter((j) => `${j.property || ""} ${j.client || ""} ${j.trade || ""}`.toLowerCase().includes(q))
          : quickFiltered;
        // Within the active tab, leads bubble to the top — they're the
        // newest external work and need triage before older quotes.
        // Waiting on customer: the longest-waiting quote first (chase it).
        // Billing: to-invoice before awaiting-payment (stable sort keeps the
        // existing order inside each group).
        const filtered = quickFilter === "waiting"
          ? [...queryFiltered].sort((a, b) => (a.quote_sent_at || "").localeCompare(b.quote_sent_at || ""))
          : jobTab === "active"
          ? [...queryFiltered].sort((a, b) => {
              const al = a.status === "lead" ? 0 : 1;
              const bl = b.status === "lead" ? 0 : 1;
              if (al !== bl) return al - bl;
              return (b.created_at || "").localeCompare(a.created_at || "");
            })
          : jobTab === "billing"
          ? [...queryFiltered].sort((a, b) => (a.status === "complete" ? 0 : 1) - (b.status === "complete" ? 0 : 1))
          : queryFiltered;

        const quickLabel = quickFilter === "lead" ? t("jobs.filterLead")
          : quickFilter === "toSend" ? t("dash.toSend")
          : quickFilter === "waiting" ? t("dash.waitingOnCustomer")
          : quickFilter === "toInvoice" ? t("dash.toInvoice")
          : quickFilter === "unpaid" ? t("dash.unpaid")
          : "";
        const filterChip = quickFilter ? (
          <div className="mb" style={{ display: "flex" }}>
            <span className="chip" style={{ background: pillBg, border: "1px solid var(--color-primary)", color: "var(--color-primary)", fontSize: 13 }}>
              {t("jobs.showing").replace("{label}", quickLabel).replace("{n}", String(quickFiltered.length))}
              <button
                type="button"
                onClick={() => setQuickFilter(null)}
                aria-label={t("jobs.showAll")}
                style={{ background: "transparent", border: "none", padding: "0 0 0 2px", color: "inherit", display: "inline-flex", alignItems: "center", cursor: "pointer" }}
              >
                <Icon name="close" size={13} />
              </button>
            </span>
          </div>
        ) : null;

        // Nothing to show yet because the data hasn't fully loaded (cold
        // start, a deep link written at boot, offline with no snapshot) —
        // say loading, not "all done here" / "no jobs".
        if (!filtered.length && !dataReady) {
          return (
            <>
              {filterChip}
              <div className="cd dim" style={{ textAlign: "center", padding: 24 }}>{t("common.loading")}</div>
            </>
          );
        }

        // A filtered slice that's empty means that pile is cleared — say so
        // calmly and offer a way out, instead of the generic "no jobs".
        if (quickFilter && !quickFiltered.length) {
          return (
            <>
              {filterChip}
              <div className="cd" style={{ textAlign: "center", padding: 24 }}>
                <Icon name="checkCircle" size={30} color="var(--color-success)" />
                <div style={{ fontFamily: "Oswald", fontSize: 18, marginTop: 8 }}>{t("jobs.filterDone")}</div>
                <p className="dim" style={{ fontSize: 14, margin: "4px 0 14px" }}>{t("jobs.filterDoneSub")}</p>
                <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                  <button className="bo" onClick={() => setQuickFilter(null)}>{t("jobs.showAll")}</button>
                  <button className="bb" onClick={() => setPage("dash")}>{t("jobs.backHome")}</button>
                </div>
              </div>
            </>
          );
        }

        if (!filtered.length) {
          return (
            <>
            {filterChip}
            <div className="cd" style={{ textAlign: "center", padding: 24 }}>
              <p className="dim">
                {jobTab === "active"
                  ? t("jobs.noActive")
                  : jobTab === "billing"
                  ? t("jobs.noBilling")
                  : jobTab === "paid"
                  ? t("jobs.noPaid")
                  : t("jobs.noArchived")}
              </p>
              {jobTab === "active" && (
                <button className="bb mt" onClick={() => setPage("qf")} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Icon name="quote" size={14} />{t("jobs.startQuote")}
                </button>
              )}
            </div>
            </>
          );
        }

        const cards = filtered.map((j) => {
          const w = getWorkers(j);
          const isSel = selectMode && selectedIds.includes(j.id);
          // Status-aware triage hint for the collapsed card's second row —
          // surfaces the job's next-action context the way the mockup does
          // (On site · <tech>, Ready to invoice, …). Icons are curated names
          // from Icon.tsx; an unknown name renders nothing rather than crash.
          const hint: { icon: string; text: string } = (() => {
            switch (j.status) {
              // A lead's own words ("Leaky faucet in the…") say more than "New lead".
              case "lead": {
                // The server already drafted a quote from the request.
                const draft = leadDraftTotal(j.rooms);
                if (draft !== null) return { icon: "sparkle", text: t("jobs.hintDraftReady").replace("{amt}", `$${Math.round(draft).toLocaleString()}`) };
                // The request itself shows as the card's summary line.
                return { icon: "quote", text: t("jobs.hintNewLead") };
              }
              case "quoted":    return j.quote_sent_at
                ? (Number(j.quote_view_count) > 0
                  ? { icon: "eye", text: (Number(j.quote_view_count) > 1 ? t("jobs.hintSentOpenedN").replace("{n}", String(j.quote_view_count)) : t("jobs.hintSentOpened")).replace("{ago}", sentAgo(j.quote_sent_at)) }
                  : { icon: "send", text: t("jobs.hintSentAgo").replace("{ago}", sentAgo(j.quote_sent_at)) })
                : { icon: "warn", text: t("jobs.hintNotSent") };
              case "accepted":  return { icon: "schedule", text: t("jobs.hintScheduleIt") };
              case "scheduled": return { icon: "schedule", text: j.job_date || t("status.scheduled") };
              case "active":    return { icon: "worker", text: w.length ? `${t("jobs.hintOnSite")} · ${w[0].name}` : t("jobs.hintInProgress") };
              case "complete":  return { icon: "receipt", text: t("jobs.hintReadyToInvoice") };
              case "invoiced":  return { icon: "receipt", text: t("jobs.hintInvoiceSent") };
              case "paid":      return { icon: "checkCircle", text: t("status.paid") };
              default:          return { icon: "dot", text: j.status || "" };
            }
          })();

          // One-sentence "what is this job" line (job-summary.ts): the owner's
          // edit, else built from the quote lines, else the lead's request.
          const cardSummary = summaryLine(readBlob(j.rooms));

          return (
            <div key={j.id} id={`job-row-${j.id}`} className="cd mb statusstrip" style={{ ["--c" as any]: statusColor(j.status), ...(isSel ? { outline: "2px solid var(--color-primary)", outlineOffset: -2 } : {}) }}>
              {/* Collapsed header — in select mode a tap toggles the checkbox
                  instead of opening the detail screen. */}
              <div
                style={{ cursor: "pointer", display: "flex", alignItems: "flex-start", gap: selectMode ? 10 : 0 }}
                onClick={() => (selectMode ? toggleSelected(j.id) : setDetailJobId(j.id))}
                {...(selectMode ? { role: "checkbox", "aria-checked": isSel } : {})}
              >
                {selectMode && (
                  <span
                    aria-hidden
                    style={{
                      width: 22, height: 22, borderRadius: 6, flexShrink: 0, marginTop: 2,
                      display: "inline-flex", alignItems: "center", justifyContent: "center",
                      border: `2px solid ${isSel ? "var(--color-primary)" : "var(--color-border-dark-2)"}`,
                      background: isSel ? "var(--color-primary)" : "transparent",
                    }}
                  >
                    {isSel && <Icon name="check" size={14} color="#fff" strokeWidth={3} />}
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                {/* Row 1 — client headline + address (map pin) · amount */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontFamily: "Oswald", fontWeight: 600, fontSize: 17, letterSpacing: ".3px", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                        {j.property || t("jobs.noAddress")}
                      </span>
                      {j.property && (
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.property)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title={t("jobs.map")}
                          style={{ color: "var(--color-primary)", display: "inline-flex", flexShrink: 0 }}
                        >
                          <Icon name="mapPin" size={13} color="var(--color-primary)" />
                        </a>
                      )}
                    </div>
                    {j.client && (
                      <div className="dim" style={{ fontSize: 13.5, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {j.client}
                      </div>
                    )}
                  </div>
                  {/* A lead has no price yet — show how long it's been waiting. */}
                  {j.status === "lead" ? (
                    <div style={{ fontFamily: "Oswald", fontWeight: 600, fontSize: 14, whiteSpace: "nowrap", color: "#ff3d6e", paddingTop: 2 }}>
                      {t("jobs.leadAge").replace("{ago}", sentAgo(j.created_at))}
                    </div>
                  ) : (
                    <div style={{ fontFamily: "Oswald", fontWeight: 700, fontSize: 20, whiteSpace: "nowrap", color: "var(--color-money)" }}>
                      ${(j.total || 0).toFixed(0)}
                    </div>
                  )}
                </div>

                {cardSummary && (
                  <div
                    style={{
                      fontSize: 13.5, lineHeight: 1.35, marginTop: 6, opacity: 0.85,
                      display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden",
                    }}
                  >
                    {cardSummary}
                  </div>
                )}

                {/* A job being worked: hours and materials used vs quoted. */}
                {(j.status === "active" || j.status === "scheduled") && <JobMarginBars m={marginOf(j)} compact />}

                {/* Row 2 — status chip · next-action hint + chevron */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 9, gap: 8 }}>
                  <span
                    className="chip"
                    style={{
                      fontFamily: "Oswald",
                      textTransform: "uppercase",
                      letterSpacing: ".06em",
                      color: statusColor(j.status),
                      background: statusColor(j.status) + "1f",
                      border: `1px solid ${statusColor(j.status)}66`,
                      flexShrink: 0,
                    }}
                  >
                    {j.status === "lead" ? t("jobs.lead") : (t(`status.${j.status}`) || j.status)}
                  </span>
                  {/* minWidth 0 + ellipsis: a long hint (a lead's request) trims
                      instead of pushing the card wider than the phone. */}
                  <span className="dim" style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap", minWidth: 0 }}>
                    <Icon name={hint.icon} size={12} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{hint.text}</span>
                    <Icon name="next" size={14} />
                  </span>
                </div>
                </div>
              </div>
            </div>
          );
        });

        const visibleIds = filtered.map((j) => j.id);
        const allSel = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
        // Paid tab: one tap files every paid job away (reversible).
        const archiveAllPaid = async () => {
          const ids = baseFiltered.map((j) => j.id);
          const n = String(ids.length);
          if (!await useStore.getState().showConfirm(t("jobs.archive"), t("jobs.archiveAllPaidQ").replace("{n}", n))) return;
          const done = await archiveMany(ids);
          // 0 = every write failed and db.patch already toasted why.
          if (done === 0) return;
          useStore.getState().showToast(t("jobs.archivedMany").replace("{n}", String(done)), done < ids.length ? "warning" : "success");
        };
        return (
          <>
            {filterChip}
            {cards}
            {jobTab === "paid" && !selectMode && baseFiltered.length > 0 && (
              <div className="linkrow dim" onClick={archiveAllPaid} style={{ cursor: "pointer", fontSize: 14, borderBottom: "none" }}>
                <span className="lf"><span className="ic"><Icon name="package" size={15} /></span> {t("jobs.archiveAllPaid").replace("{n}", String(baseFiltered.length))}</span>
                <Icon name="next" size={15} />
              </div>
            )}
            {/* Bulk status bar — sticks above the bottom nav while scrolling. */}
            {selectMode && (
              <div
                style={{
                  position: "sticky",
                  bottom: navBottom ? "calc(var(--nav-h) + env(safe-area-inset-bottom) + 8px)" : 12,
                  zIndex: 30, marginTop: 4, padding: 10, borderRadius: 14,
                  background: darkMode ? "var(--color-card-dark)" : "var(--color-card-light)",
                  border: "1.5px solid var(--color-primary)",
                  boxShadow: "0 10px 30px rgba(0,0,0,.55)",
                  display: "flex", flexDirection: "column", gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span style={{ fontFamily: "Oswald", fontSize: 15, letterSpacing: ".3px" }}>
                    {selectedIds.length} {t("jobs.selectedCount")}
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    {jobTab !== "archive" && (
                      <button
                        className="bo"
                        disabled={!selectedIds.length || bulkBusy}
                        onClick={bulkArchive}
                        style={{ width: "auto", fontSize: 13, padding: "4px 10px", display: "inline-flex", alignItems: "center", gap: 5 }}
                      >
                        <Icon name="package" size={13} /> {t("jobs.archive")}
                      </button>
                    )}
                    <button
                      className="bo"
                      onClick={() => setSelectedIds(allSel ? [] : visibleIds)}
                      style={{ width: "auto", fontSize: 13, padding: "4px 10px" }}
                    >
                      {allSel ? t("jobs.clearSelection") : t("jobs.selectAll")}
                    </button>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="bo"
                    onClick={() => setStatusSheet("bulk")}
                    aria-label={t("jobs.setStatusTo")}
                    aria-haspopup="dialog"
                    style={{
                      flex: 1, fontSize: 15, textAlign: "left", display: "inline-flex", alignItems: "center", gap: 8,
                      ...(bulkStatus ? { color: statusColor(bulkStatus), borderColor: statusColor(bulkStatus) + "88" } : {}),
                    }}
                  >
                    {bulkStatus && <span aria-hidden style={{ width: 10, height: 10, borderRadius: 99, background: statusColor(bulkStatus), flexShrink: 0 }} />}
                    {bulkStatus ? statusLabel(bulkStatus) : t("jobs.setStatusTo")}
                  </button>
                  <button
                    className="bb"
                    disabled={!selectedIds.length || !bulkStatus || bulkBusy}
                    onClick={bulkApply}
                    style={{ width: "auto", padding: "8px 16px", fontSize: 15, opacity: !selectedIds.length || !bulkStatus || bulkBusy ? 0.5 : 1 }}
                  >
                    {bulkBusy ? "…" : t("jobs.apply")}
                  </button>
                </div>
              </div>
            )}
          </>
        );
      })()}

      <div style={{ textAlign: "center", marginTop: 16 }}>
        <p className="dim" style={{ fontSize: 14 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, justifyContent: "center" }}>
            <Icon name="tip" size={14} color="var(--color-highlight)" />
            {jobTab === "active" ? t("jobs.tipActive") : jobTab === "billing" ? t("jobs.tipBilling") : jobTab === "archive" ? t("jobs.tipArchive") : t("jobs.tipPaid")}
          </span>
        </p>
      </div>
        </>
      )}

      {/* Manual status picker — mounted out here so it opens over any level */}
      <StatusSheet
        open={statusSheet !== null}
        current={statusSheet === "bulk" ? bulkStatus : jobs.find((j) => j.id === detailJobId)?.status}
        title={statusSheet === "bulk" ? t("jobs.setStatusTo") : undefined}
        onClose={() => setStatusSheet(null)}
        onPick={(st) => {
          const which = statusSheet;
          setStatusSheet(null);
          if (which === "bulk") { setBulkStatus(st); return; }
          const job = jobs.find((j) => j.id === detailJobId);
          if (job && st !== job.status) void setStatus(job.id, st);
        }}
      />

      {/* Print — the customer's quote PDF or the invoice (job view's top button) */}
      {(() => {
        const pj = jobs.find((j) => j.id === detailJobId);
        const rooms = pj ? readBlob(pj.rooms).rooms : null;
        return (
          <PrintSheet
            open={printSheet && !!pj}
            status={pj?.status}
            hasQuote={Array.isArray(rooms) && rooms.length > 0}
            onClose={() => setPrintSheet(false)}
            onQuote={() => { setPrintSheet(false); if (pj) openJobQuotePdf(pj, org); }}
            onInvoice={() => { setPrintSheet(false); if (pj) generateInvoice(pj); }}
          />
        );
      })()}

      {/* Record payment (cash / check / own card terminal) */}
      {recordPay && (() => {
        const rj = jobs.find((j) => j.id === recordPay.jobId);
        const { paid, due } = rj ? balanceOf(rj) : { paid: 0, due: 0 };
        const amt = parseFloat(recordPay.amount);
        const over = amt > due + 0.009 ? amt - due : 0;
        const methodLabel = t(`jobs.payMethod.${recordPay.method}`);
        return (
          <div onClick={() => !recordPay.busy && setRecordPay(null)} className="sheet-overlay">
            <div onClick={(e) => e.stopPropagation()} className="cd sheet" style={{ maxWidth: 420, paddingTop: 20 }}>
              <h3 style={{ fontFamily: "Oswald", fontSize: 19, textTransform: "uppercase", marginBottom: 4 }}>{t("jobs.recordPayment")}</h3>
              <div className="dim" style={{ fontSize: 13, marginBottom: 12 }}>
                {rj?.property}{paid > 0 ? ` · ${t("jobs.alreadyPaid")} $${paid.toFixed(2)}` : ""} · {t("jobs.balanceDue")} ${due.toFixed(2)}
              </div>
              <label className="sl">{t("jobs.amountReceived")}</label>
              <div className="row" style={{ gap: 6, margin: "4px 0 12px", alignItems: "center" }}>
                <span>$</span>
                <input type="number" inputMode="decimal" min="0" step="0.01" value={recordPay.amount} onChange={(e) => setRecordPay({ ...recordPay, amount: e.target.value, confirmOver: false })} style={{ flex: 1 }} />
                {due > 0 && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => setRecordPay({ ...recordPay, amount: due.toFixed(2), confirmOver: false })}
                    style={{ flexShrink: 0, cursor: "pointer", background: "transparent", border: "1px solid var(--color-success)", color: "var(--color-success)", fontSize: 12 }}
                  >
                    {t("jobs.fullBalance")}
                  </button>
                )}
              </div>
              {over > 0 && recordPay.confirmOver && (
                <div style={{ fontSize: 13, color: "var(--color-warning)", margin: "-6px 0 12px", display: "flex", alignItems: "flex-start", gap: 6 }}>
                  <Icon name="warn" size={14} color="var(--color-warning)" /> {t("jobs.overBalanceWarn").replace("{over}", over.toFixed(2))}
                </div>
              )}
              <label className="sl">{t("jobs.paidBy")}</label>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6, margin: "4px 0 16px" }}>
                {(["cash", "check", "card", "other"] as const).map((m) => (
                  <button key={m} type="button" className={recordPay.method === m ? "bb" : "bo"} onClick={() => setRecordPay({ ...recordPay, method: m })} style={{ fontSize: 13, padding: "7px 0" }}>
                    {t(`jobs.payMethod.${m}`)}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="bo" onClick={() => setRecordPay(null)} disabled={recordPay.busy} style={{ flex: 1 }}>{t("common.cancel")}</button>
                {/* The label says exactly what gets saved: "Save $120.00 · Cash". */}
                <button className="bg" onClick={saveRecordPay} disabled={recordPay.busy} style={{ flex: 2 }}>
                  {recordPay.busy
                    ? t("jobs.savingPayment")
                    : amt > 0
                    ? t("jobs.savePaymentAmt").replace("{amt}", amt.toFixed(2)).replace("{method}", methodLabel)
                    : t("jobs.savePayment")}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Status → Paid with a balance still owed: record it, or just mark it. */}
      {paidChoice && (() => {
        const pj = jobs.find((j) => j.id === paidChoice.jobId);
        const full = { width: "100%", padding: "10px", fontSize: 15, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7 } as const;
        return (
          <div onClick={() => setPaidChoice(null)} className="sheet-overlay">
            <div onClick={(e) => e.stopPropagation()} className="cd sheet" style={{ maxWidth: 420, paddingTop: 20 }}>
              <h3 style={{ fontFamily: "Oswald", fontSize: 19, textTransform: "uppercase", marginBottom: 4 }}>
                {t("jobs.paidOwedTitle").replace("{due}", paidChoice.due.toFixed(2))}
              </h3>
              {pj?.property && <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>{pj.property}</div>}
              <p style={{ fontSize: 14, margin: "0 0 14px", lineHeight: 1.45 }}>{t("jobs.paidOwedBody")}</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <button className="bg" style={full} onClick={() => { setPaidChoice(null); if (pj) openRecordPay(pj, true); }}>
                  <Icon name="checkCircle" size={15} /> {t("jobs.recordPayment")}
                </button>
                <button
                  className="bo"
                  style={full}
                  onClick={async () => {
                    const id = paidChoice.jobId;
                    setPaidChoice(null);
                    await applyStatus(id, "paid");
                    loadAll();
                  }}
                >
                  {t("jobs.justMarkPaid")}
                </button>
                <button
                  type="button"
                  onClick={() => setPaidChoice(null)}
                  className="dim"
                  style={{ background: "none", border: "none", fontSize: 13, padding: 6, cursor: "pointer" }}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Edit the job summary — the card line + the paragraph. An empty box
          (or the automatic text) follows the quote again. */}
      {summarySheet && (() => {
        const sj = jobs.find((j) => j.id === summarySheet.jobId);
        const auto = sj ? jobSummary(readBlob(sj.rooms)).auto : { short: "", long: "" };
        const save = async (short: string, long: string) => {
          setSummarySheet((s) => (s ? { ...s, busy: true } : s));
          await patchBlob(summarySheet.jobId, (b) => summaryEditDelta(b, short, long));
          setSummarySheet(null);
        };
        const field = { width: "100%", fontSize: 15, padding: "8px 10px", borderRadius: 8, fontFamily: "inherit" } as const;
        return (
          <div onClick={() => !summarySheet.busy && setSummarySheet(null)} className="sheet-overlay">
            <div onClick={(e) => e.stopPropagation()} className="cd sheet" style={{ maxWidth: 480, paddingTop: 20 }}>
              <h3 style={{ fontFamily: "Oswald", fontSize: 19, textTransform: "uppercase", marginBottom: 4 }}>{t("jobs.summaryTitle")}</h3>
              <p className="dim" style={{ fontSize: 13, margin: "0 0 12px", lineHeight: 1.4 }}>{t("jobs.summaryHelp")}</p>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>{t("jobs.summaryShort")}</label>
              <input
                value={summarySheet.short}
                placeholder={auto.short}
                maxLength={200}
                onChange={(e) => setSummarySheet({ ...summarySheet, short: e.target.value })}
                style={{ ...field, marginBottom: 12 }}
              />
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>{t("jobs.summaryLong")}</label>
              <textarea
                value={summarySheet.long}
                placeholder={auto.long}
                rows={5}
                maxLength={1500}
                onChange={(e) => setSummarySheet({ ...summarySheet, long: e.target.value })}
                style={{ ...field, resize: "vertical", marginBottom: 14 }}
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <button className="bb" disabled={summarySheet.busy} onClick={() => { void save(summarySheet.short, summarySheet.long); }} style={{ width: "100%", padding: "10px", fontSize: 15 }}>
                  {t("common.save")}
                </button>
                <button className="bo" disabled={summarySheet.busy} onClick={() => { void save("", ""); }} style={{ width: "100%", padding: "10px", fontSize: 15 }}>
                  {t("jobs.summaryReset")}
                </button>
                <button
                  type="button"
                  onClick={() => !summarySheet.busy && setSummarySheet(null)}
                  className="dim"
                  style={{ background: "none", border: "none", fontSize: 13, padding: 6, cursor: "pointer" }}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bulk → Paid with balances owed: log each job's balance as a payment. */}
      {bulkPaid && (() => {
        const owing = jobs.filter((j) => selectedIds.includes(j.id) && j.status !== "paid" && balanceOf(j).due > 0.009);
        const totalDue = owing.reduce((s, j) => s + balanceOf(j).due, 0);
        return (
          <div onClick={() => !bulkPaid.busy && setBulkPaid(null)} className="sheet-overlay">
            <div onClick={(e) => e.stopPropagation()} className="cd sheet" style={{ maxWidth: 420, paddingTop: 20 }}>
              <h3 style={{ fontFamily: "Oswald", fontSize: 19, textTransform: "uppercase", marginBottom: 6 }}>
                {t("jobs.bulkPaidTitle").replace("{n}", String(owing.length))}
              </h3>
              <p style={{ fontSize: 14, margin: "0 0 10px", lineHeight: 1.45 }}>
                {t("jobs.bulkPaidBody").replace("{amt}", totalDue.toFixed(2))}
              </p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6, margin: "4px 0 16px" }}>
                {(["cash", "check", "card", "other"] as const).map((m) => (
                  <button key={m} type="button" className={bulkPaid.method === m ? "bb" : "bo"} disabled={bulkPaid.busy} onClick={() => setBulkPaid({ ...bulkPaid, method: m })} style={{ fontSize: 13, padding: "7px 0" }}>
                    {t(`jobs.payMethod.${m}`)}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="bo" onClick={() => setBulkPaid(null)} disabled={bulkPaid.busy} style={{ flex: 1 }}>{t("common.cancel")}</button>
                <button className="bg" onClick={confirmBulkPaid} disabled={bulkPaid.busy} style={{ flex: 2 }}>
                  {bulkPaid.busy ? t("jobs.savingPayment") : t("jobs.bulkPaidConfirm")}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Payment QR overlay — flips to "Payment received" once the job's
          paid-to-date rises (the 8s poll above picks it up). */}
      {payQR && (() => {
        const live = jobs.find((j) => j.id === payQR.jobId);
        const received = !!live && ((live.amount_paid || 0) > payQR.startPaid + 0.009 || live.status === "paid");
        const liveDue = live ? balanceOf(live).due : 0;
        return (
        <div
          onClick={() => setPayQR(null)}
          style={{
            position: "fixed", inset: 0,
            background: "rgba(0,0,0,0.9)",
            display: "flex", alignItems: "center", justifyContent: "center",
            zIndex: 999, cursor: "pointer",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ textAlign: "center", cursor: "default" }}
          >
            {received ? (
              <>
                <Icon name="checkCircle" size={64} color="var(--color-success)" style={{ margin: "0 auto 10px", display: "block" }} />
                <div style={{ fontSize: 26, fontFamily: "Oswald", fontWeight: 700, color: "#fff", marginBottom: 6 }}>
                  {t("jobs.paymentReceived")}
                </div>
                <div style={{ fontSize: 15, color: liveDue > 0.009 ? "var(--color-warning)" : "#00cc66", marginBottom: 18 }}>
                  {liveDue > 0.009 ? t("jobs.stillDue").replace("{due}", liveDue.toFixed(2)) : t("jobs.paidInFull")}
                </div>
                <button className="bg" onClick={() => setPayQR(null)} style={{ fontSize: 15, padding: "8px 28px" }}>
                  {t("common.done")}
                </button>
              </>
            ) : (
              <>
            <div style={{ fontSize: 16, color: "#888", fontFamily: "Oswald", textTransform: "uppercase", letterSpacing: ".08em", marginBottom: 12 }}>
              {t("jobs.scanToPay")}
            </div>
            <div style={{ background: "#fff", display: "inline-block", padding: 16, borderRadius: 12, marginBottom: 12 }}>
              <QRCodeSVG value={payQR.url} size={200} level="M" />
            </div>
            <div style={{ fontSize: 32, fontFamily: "Oswald", fontWeight: 700, color: "#00cc66", marginBottom: 4 }}>
              ${payQR.amount.toLocaleString()}
            </div>
            <div style={{ fontSize: 14, color: "#888", marginBottom: 16 }}>
              {t("jobs.qrInstructions")}
            </div>
            {/* Same /pay link as the QR — copy or share it to text the customer.
                It never expires and always bills the live balance. */}
            <div style={{ maxWidth: 320, margin: "0 auto 16px" }}>
              <div style={{ fontSize: 12, color: "#888", fontFamily: "Oswald", textTransform: "uppercase", letterSpacing: ".08em", marginBottom: 6 }}>
                {t("jobs.payLinkOr")}
              </div>
              <div style={{ fontSize: 12, color: "#bbb", background: "rgba(255,255,255,.06)", border: "1px solid #333", borderRadius: 8, padding: "7px 10px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginBottom: 8, userSelect: "all" }}>
                {payQR.url}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  className="bo"
                  style={{ flex: 1, fontSize: 14, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                  onClick={async () => {
                    try { await navigator.clipboard.writeText(payQR.url); useStore.getState().showToast(t("jobs.payLinkCopied"), "success"); }
                    catch { useStore.getState().showToast(t("jobs.copyFailed"), "error"); }
                  }}
                >
                  <Icon name="copy" size={14} /> {t("common.copy")}
                </button>
                {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
                  <button
                    className="bb"
                    style={{ flex: 1, fontSize: 14, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                    onClick={() => {
                      const text = t("jobs.payLinkMsg").replace("{amount}", payQR.amount.toLocaleString());
                      navigator.share({ text: `${text} ${payQR.url}` }).catch(() => {});
                    }}
                  >
                    <Icon name="send" size={14} /> {t("jobs.payLinkShare")}
                  </button>
                )}
              </div>
            </div>
            <button
              className="bo"
              onClick={() => setPayQR(null)}
              style={{ fontSize: 15, padding: "6px 16px", color: "#888" }}
            >
              {t("common.close")}
            </button>
              </>
            )}
          </div>
        </div>
        );
      })()}

      {/* Photo viewer overlay — full-screen lightbox with close button.
          touch-action:pinch-zoom lets the browser handle pinch-to-zoom on
          mobile; double-tap on iOS / Android also zooms by default. */}
      {receiptOpen && (() => {
        const r = receipts.find((x) => x.id === receiptOpen);
        const src = r && (isPrivatePath(r.photo_url) ? signedReceipts[r.photo_url] : r.photo_url);
        return r ? (
          <ReceiptItemsSheet
            receipt={r}
            onViewPhoto={src ? () => setViewPhoto(src) : undefined}
            onClose={() => setReceiptOpen(null)}
          />
        ) : null;
      })()}
      <CameraModal
        open={!!receiptCam}
        onClose={() => setReceiptCam(null)}
        onCapture={(fs) => { if (receiptCam && fs.length) setReceiptSheet({ jobId: receiptCam, files: fs }); }}
        title={t("jobs.addReceipt")}
        maxSize={2400}
        quality={0.9}
      />
      {receiptSheet && (() => {
        const rj = jobs.find((j) => j.id === receiptSheet.jobId);
        return rj ? (
          <ReceiptScanSheet job={rj} initialFiles={receiptSheet.files} onClose={() => setReceiptSheet(null)} />
        ) : null;
      })()}
      {viewPhoto && (
        <div
          onClick={() => setViewPhoto(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.95)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            cursor: "pointer",
            overflow: "auto",
          }}
        >
          <button
            onClick={(e) => { e.stopPropagation(); setViewPhoto(null); }}
            aria-label={t("common.close")}
            style={{
              position: "fixed",
              top: "calc(12px + env(safe-area-inset-top, 0px))",
              right: 12,
              width: 40,
              height: 40,
              borderRadius: 20,
              background: "rgba(255,255,255,0.15)",
              border: "1px solid rgba(255,255,255,0.3)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              zIndex: 10000,
              padding: 0,
            }}
          >
            <Icon name="close" size={20} color="#fff" />
          </button>
          <a
            href={viewPhoto}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: "calc(16px + env(safe-area-inset-top, 0px))",
              left: 16,
              fontSize: 14,
              color: "rgba(255,255,255,0.7)",
              textDecoration: "underline",
              zIndex: 10000,
            }}
          >
            {t("jobs.openOriginal")}
          </a>
          <img
            src={viewPhoto}
            alt={t("jobs.receiptSingular")}
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: "100vw",
              maxHeight: "100vh",
              objectFit: "contain",
              touchAction: "pinch-zoom",
              cursor: "default",
            }}
          />
        </div>
      )}

      {/* Record an offline approval — mounted with the other modals so it
          renders over the detail screen. */}
      {approvalJob && <RecordApprovalSheet job={approvalJob} onClose={() => setApprovalJob(null)} />}

      {/* Review-request modal — auto-opens when a job hits complete/paid,
          or when the user clicks "📨 Request Review" on a job row. */}
      <ReviewRequestModal
        job={reviewJob}
        onClose={() => setReviewJob(null)}
        onSent={() => loadAll()}
      />

      {/* Make-recurring modal — converts a one-off job into a recurring
          template by inserting a recurring_jobs row. Original job is
          left untouched; the cron at /api/recurring/fire spawns fresh
          jobs from the template on cadence. */}
      {recurringFrom && (
        <MakeRecurringModal
          job={recurringFrom}
          orgId={user.org_id}
          onClose={() => setRecurringFrom(null)}
          onCreated={async () => {
            setRecurringFrom(null);
            await loadAll();
          }}
        />
      )}
    </div>
  );
}

function MakeRecurringModal({
  job,
  orgId,
  onClose,
  onCreated,
}: {
  job: Job;
  orgId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [cadence, setCadence] = useState<Cadence>("monthly");
  const [dayOfWeek, setDayOfWeek] = useState<number>(1);
  const [dayOfMonth, setDayOfMonth] = useState<number>(1);
  const [hour, setHour] = useState<number>(9);
  const [title, setTitle] = useState<string>(job.property || "");
  const [saving, setSaving] = useState(false);

  const isWeekly = cadence === "weekly" || cadence === "biweekly";

  const save = async () => {
    setSaving(true);
    let templateRooms: unknown = {};
    try {
      // stripAiHrs: each visit is its own job, not this quote's AI estimate.
      templateRooms = stripAiHrsFromBlob(typeof job.rooms === "string" ? JSON.parse(job.rooms) : job.rooms);
    } catch {
      templateRooms = {};
    }
    const nextFire = computeNextFire(new Date(), cadence, {
      dayOfWeek: isWeekly ? dayOfWeek : undefined,
      dayOfMonth: !isWeekly ? dayOfMonth : undefined,
      hour,
    });
    await db.post("recurring_jobs", {
      org_id: orgId,
      customer_id: job.customer_id ?? null,
      address_id: job.address_id ?? null,
      property: job.property,
      client: job.client,
      template_rooms: templateRooms,
      title: title.trim() || job.property || "Recurring service",
      cadence,
      day_of_week: isWeekly ? dayOfWeek : null,
      day_of_month: !isWeekly ? dayOfMonth : null,
      hour,
      is_active: true,
      next_fire_at: nextFire.toISOString(),
    });
    setSaving(false);
    useStore.getState().showToast(t("jobs.recurringCreated"), "success");
    onCreated();
  };

  return (
    <div
      onClick={onClose}
      className="sheet-overlay"
      style={{ zIndex: 1500 }}
    >
      <div
        className="cd sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row mb" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ fontSize: 17 }}>{t("jobs.makeRecurring")}</h3>
          <button className="bo" onClick={onClose} style={{ padding: "2px 8px" }}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div style={{ fontSize: 14, color: "#888", marginBottom: 10 }}>
          {t("jobs.recurringFrom")} <strong>{job.property}</strong>{job.client ? ` · ${job.client}` : ""}.
          {" "}{t("jobs.recurringDesc")}
        </div>

        <div className="g2 mb" style={{ gap: 8 }}>
          <div>
            <label className="sl">{t("jobs.title")}</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("jobs.titlePlaceholder")}
              style={{ marginTop: 4 }}
            />
          </div>
          <div>
            <label className="sl">{t("jobs.cadence")}</label>
            <select
              value={cadence}
              onChange={(e) => setCadence(e.target.value as Cadence)}
              style={{ marginTop: 4 }}
            >
              {CADENCES.map((c) => (
                <option key={c} value={c}>{CADENCE_LABELS[c]}</option>
              ))}
            </select>
          </div>
          {isWeekly ? (
            <div>
              <label className="sl">{t("jobs.dayOfWeek")}</label>
              <select
                value={dayOfWeek}
                onChange={(e) => setDayOfWeek(parseInt(e.target.value, 10))}
                style={{ marginTop: 4 }}
              >
                {DAY_OF_WEEK_LABELS.map((lbl, i) => (
                  <option key={i} value={i}>{lbl}</option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label className="sl">{t("jobs.dayOfMonth")}</label>
              <input
                type="number"
                min={1}
                max={28}
                value={dayOfMonth}
                onChange={(e) => setDayOfMonth(parseInt(e.target.value, 10) || 1)}
                style={{ marginTop: 4 }}
              />
            </div>
          )}
          <div>
            <label className="sl">{t("jobs.hourLabel")}</label>
            <input
              type="number"
              min={0}
              max={23}
              value={hour}
              onChange={(e) => setHour(parseInt(e.target.value, 10) || 0)}
              style={{ marginTop: 4 }}
            />
          </div>
        </div>

        <div style={{ fontSize: 13, color: "#888", marginTop: 4 }}>
          {t("jobs.firstFire")} <strong>{formatNextFire(computeNextFire(new Date(), cadence, { dayOfWeek: isWeekly ? dayOfWeek : undefined, dayOfMonth: !isWeekly ? dayOfMonth : undefined, hour }).toISOString())}</strong>
        </div>

        <div className="row" style={{ marginTop: 12, gap: 6 }}>
          <button className="bb" onClick={save} disabled={saving} style={{ fontSize: 14 }}>
            {saving ? t("jobs.saving") : t("jobs.create")}
          </button>
          <button className="bo" onClick={onClose} style={{ fontSize: 14 }}>{t("common.cancel")}</button>
        </div>
      </div>
    </div>
  );
}

function JobNotesInput({ job }: { job: Job }) {
  const initial = readBlob(job.rooms).jobNotes || "";
  const [value, setValue] = useState(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSaved = useRef(initial);
  const valueRef = useRef(value);
  valueRef.current = value;

  const save = async (note: string) => {
    if (note === lastSaved.current) return;
    lastSaved.current = note;
    await patchBlob(job.id, { jobNotes: note });
  };

  useEffect(() => {
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        save(valueRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <textarea
      placeholder={t("jobs.jobNotes")}
      value={value}
      onChange={(e) => {
        const v = e.target.value;
        setValue(v);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => save(v), 500);
      }}
      onBlur={() => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        save(valueRef.current);
      }}
      onClick={(e) => e.stopPropagation()}
      style={{ fontSize: 14, height: 50, resize: "vertical" }}
    />
  );
}
