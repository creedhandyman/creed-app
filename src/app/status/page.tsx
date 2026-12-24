"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import type { Job, Organization, Room } from "@/lib/types";
import { Suspense } from "react";
import { Icon } from "@/components/Icon";
import { openJobQuotePdf } from "@/lib/quote-pdf";
import { itemInTier, tierDeltas, visibleTiers, TIER_KEYS, TIER_NAME, RECOMMENDED_TIER, type TierKey } from "@/lib/tiers";
import { scopeFingerprint } from "@/lib/approval";
import { payPlan, quotePayTotal, totalTag } from "@/lib/pay-plan";
import { bankClearing } from "@/lib/invoice-reminder";
import { TIP_PCTS, tipAllowed, tipCentsFor } from "@/lib/tips";
import { cardConsentText } from "@/lib/payments/saved-card";
import { smsConsentGranted } from "@/lib/sms-consent";
import { readBlob, tryReadBlob } from "@/lib/job-blob";
import { readQuoteSettings, readSentTier, readTierRooms } from "@/lib/quote-blob";
import { pricingInputs, quoteSections } from "@/lib/pricing";
import { readPricedRates } from "@/lib/quote-blob";
import { apiFetch } from "@/lib/api";
import { padPoint } from "@/lib/signature-pad";
import { visitText, type CustomerVisit } from "@/lib/customer-visits";
import StatusChangeOrders from "@/components/StatusChangeOrders";
import { cardsOnline, usesDejavoo } from "@/lib/card-processor";
import { usd } from "@/lib/money";
import { readableOnDark } from "@/lib/brand";
import { leaveToPay } from "@/lib/leave-to-pay";
import PublicLoadError from "@/components/PublicLoadError";
import PublicLoading from "@/components/PublicLoading";

const STATUS_STEPS = [
  { key: "quoted", label: "Quoted", icon: "📝" },
  { key: "accepted", label: "Accepted", icon: "✅" },
  { key: "scheduled", label: "Scheduled", icon: "📅" },
  { key: "active", label: "In Progress", icon: "🔨" },
  { key: "complete", label: "Complete", icon: "🏁" },
  { key: "invoiced", label: "Invoiced", icon: "🧾" },
  { key: "paid", label: "Paid", icon: "💰" },
];

// Big friendly status hero — color + icon + reassurance line per status.
// `color` drives the gradient/border/icon-tile; `text` is the brighter
// shade for the label so it reads on the dark hero.
const STATUS_HERO: Record<string, { label: string; desc: string; color: string; text: string; icon: string }> = {
  quoted:    { label: "Quote Ready", desc: "Review and approve your quote below", color: "#C00000", text: "#ff7a7a", icon: "📝" },
  accepted:  { label: "Accepted",    desc: "Thanks! We'll get you scheduled soon", color: "#ff8800", text: "#ffb86b", icon: "✅" },
  scheduled: { label: "Scheduled",   desc: "You're on the calendar",               color: "#ffcc00", text: "#ffe07a", icon: "📅" },
  active:    { label: "In Progress", desc: "Your crew is on site",                 color: "#00cc66", text: "#3ee08f", icon: "🔨" },
  complete:  { label: "Complete",    desc: "Work finished — thank you!",           color: "#2E75B6", text: "#7fb6ff", icon: "🏁" },
  invoiced:  { label: "Invoiced",    desc: "Your invoice is ready",                color: "#6a3de8", text: "#b9a3ff", icon: "🧾" },
  paid:      { label: "Paid",        desc: "Payment received — thank you!",        color: "#9d4edd", text: "#d8b6ff", icon: "💰" },
};

function StatusContent() {
  const params = useSearchParams();
  const jobId = params.get("job");
  const token = params.get("t");

  const [job, setJob] = useState<Job | null>(null);
  const [org, setOrg] = useState<Organization | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // One tap at a time: a second tap lands before the button greys out.
  const sending = useRef(false);
  const [workOrder, setWorkOrder] = useState<{ room: string; detail: string; done: boolean }[]>([]);
  // Per-quote discount surfaced from the rooms JSON blob — so customers
  // see "$200 off" or "10% return-customer discount" right above the total.
  const [discount, setDiscount] = useState<{ type: "percent" | "fixed"; value: number; label?: string } | null>(null);
  // Quote scope for the customer-facing line-item breakdown. Mirrors the
  // category aggregation the quote PDF uses (export-pdf.ts).
  const [quoteRooms, setQuoteRooms] = useState<Room[]>([]);
  // The lines exactly as saved — the approval fingerprint is computed on these.
  const [savedRooms, setSavedRooms] = useState<Room[]>([]);
  const [laborRate, setLaborRate] = useState<number | null>(null);
  // The quote's own flat-price choice (null = follow the org's default).
  const [flatChoice, setFlatChoice] = useState<boolean | null>(null);
  // What the price assumes (skipped clarifying questions on the quote).
  const [assumptions, setAssumptions] = useState<string[]>([]);
  // Materials purchase tax this quote was priced with (none on older quotes).
  const [matTaxPct, setMatTaxPct] = useState(0);
  // Drives the status-timeline reveal (steps light up + bar fills on load).
  const [revealed, setRevealed] = useState(false);
  // Three-tier quote (Essential / Complete / Premium): tier prices off the
  // blob + the customer's pick. Complete (the recommended tier) starts
  // selected. The pick drives the displayed total, the authorize amount, and
  // the deposit.
  const [tiered, setTiered] = useState(false);
  const [tierTotals, setTierTotals] = useState<Record<TierKey, number> | null>(null);
  const [acceptedTier, setAcceptedTier] = useState<TierKey | null>(null);
  const [selectedTier, setSelectedTier] = useState<TierKey>(RECOMMENDED_TIER);
  // Options can differ in SCOPE at the same price (membership model), so the
  // picker must show on the split flag, not only on a price difference.
  const [tierSplit, setTierSplit] = useState(false);
  // Sent as ONE tier (the owner's send menu): show it as a plain one-price
  // quote — no picker — and approve that tier (the server enforces it too).
  const [sentOnly, setSentOnly] = useState(false);
  // Upcoming visits from the schedule (day + start time), soonest first.
  const [visits, setVisits] = useState<CustomerVisit[]>([]);

  useEffect(() => {
    if (!jobId) { setLoading(false); return; }
    // Public, non-authenticated read — the visitor is the customer with no app
    // session (the link is texted to them, often opened in an in-app browser),
    // so we go through the service-role API route, not the anon client which
    // RLS/anon-context can't read. See /api/public/job.
    fetch(`/api/public/job?id=${encodeURIComponent(jobId)}`)
      .then((r) => {
        if (r.ok) return r.json();
        // Only a real "no such job" is a bad link; anything else is worth a retry.
        if (r.status === 404 || r.status === 400) return null;
        throw new Error("load failed");
      })
      .then((data) => {
        const j = data?.job as Job | undefined;
        if (j) {
          setJob(j);
          // Parse work order + discount off the rooms JSON blob
          try {
            const blob = readBlob(j.rooms);
            setWorkOrder((blob?.workOrder || []).map((w: { room: string; detail: string; done: boolean }) => ({
              room: w.room, detail: w.detail, done: w.done,
            })));
            const q = readQuoteSettings(blob); // same validity rules as the editor + printed quote
            if (q.discount) setDiscount(q.discount);
            if (Array.isArray(blob?.rooms)) {
              // Option tags from the work order when the lines lack them.
              setQuoteRooms(readTierRooms<Room>(blob));
              setSavedRooms(blob.rooms as Room[]);
            }
            if (q.laborRate) setLaborRate(q.laborRate);
            setFlatChoice(q.flatPricing);
            setAssumptions(q.assumptions);
            setMatTaxPct(q.materialTax && q.materialTax.pct > 0 ? q.materialTax.pct : 0);
            // Three-tier options (computed totals live on the blob).
            const tt = blob?.tierTotals;
            if (blob?.tieredQuote === true && tt && typeof tt.base === "number") {
              setTiered(true);
              setTierSplit(blob?.tierSplit === true);
              setTierTotals({
                base: tt.base || 0,
                better: typeof tt.better === "number" ? tt.better : tt.base,
                best: typeof tt.best === "number" ? tt.best : tt.base,
              });
              const at = blob?.acceptedTier;
              const sent = readSentTier(blob);
              if (sent) setSentOnly(true);
              if (at === "base" || at === "better" || at === "best") { setAcceptedTier(at); setSelectedTier(at); }
              else if (sent) setSelectedTier(sent);
              else {
                // Preselect Complete, unless it adds nothing over Essential
                // (then it isn't shown, and Essential is the same price).
                const items = readTierRooms<Room>(blob).flatMap((rm) => rm?.items || []);
                const vis = visibleTiers(items);
                setSelectedTier(vis.includes(RECOMMENDED_TIER) ? RECOMMENDED_TIER : (vis[0] ?? "base"));
              }
            }
          } catch { /* */ }
          if (data.org) setOrg(data.org as Organization);
          if (Array.isArray(data.visits)) setVisits(data.visits as CustomerVisit[]);
        }
        setLoading(false);
      })
      .catch(() => { setLoadFailed(true); setLoading(false); });
  }, [jobId]);

  // Tell the owner their customer opened the quote ("Dave opened your quote").
  // Once per browser session (a refresh isn't a second look). apiFetch forwards
  // a signed-in session if there is one, so the owner previewing their own link
  // isn't counted; link-preview bots never run this JS. Best-effort, silent.
  useEffect(() => {
    if (!job || job.status !== "quoted" || !token) return;
    const key = `c_qv_${job.id}`;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, "1"); } catch { /* private mode: report anyway */ }
    void apiFetch("/api/jobs/viewed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job: job.id, t: token }),
    }).catch(() => { /* never matters to the customer */ });
  }, [job, token]);

  // Kick off the timeline reveal shortly after mount.
  useEffect(() => {
    const id = setTimeout(() => setRevealed(true), 160);
    return () => clearTimeout(id);
  }, []);

  const currentIdx = job ? STATUS_STEPS.findIndex((s) => s.key === job.status) : -1;
  const completedCount = workOrder.filter((w) => w.done).length;

  // Signature: prospects can either draw on the canvas or type their
  // name + tick the "I authorize" box. Both paths go through the new
  // /api/jobs/approve route which stamps approved_at + approved_ip
  // server-side and auto-promotes a quoted job to accepted.
  const [signMode, setSignMode] = useState<"type" | "draw">("type");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [signed, setSigned] = useState(false);
  const [submittingSig, setSubmittingSig] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [authorized, setAuthorized] = useState(false);
  // Optional text-message consent — unchecked by default and separate from
  // approving; the exact wording shown goes with it as proof of opt-in.
  const [smsOptIn, setSmsOptIn] = useState(false);
  const smsConsentRef = useRef<HTMLLabelElement>(null);
  // Tier "Accept" buttons pick the tier and jump to the signature box.
  const signCardRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [signError, setSignError] = useState("");

  // Deposit / Stripe checkout. The default deposit is the business's own
  // setting (Ops → Settings → Quote terms, also printed on the quote PDF);
  // 0 = they don't take deposits → only "Pay in full".
  const [depositPick, setDepositPct] = useState<number | null>(null);
  const orgDepositPct = Number(org?.deposit_pct ?? 50);
  const [depositLoading, setDepositLoading] = useState(false);
  const [payError, setPayError] = useState("");
  // Tip on a final payment (lib/tips.ts). Only a percent goes to the server;
  // it works the cents out itself and re-checks that a tip is allowed.
  const [tipPct, setTipPct] = useState(0);
  // Card on file: the customer's own tick, unticked by default.
  const [saveCard, setSaveCard] = useState(false);

  const getPos = useCallback((e: React.TouchEvent | React.MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const at = "touches" in e ? e.touches[0] : (e as React.MouseEvent);
    return padPoint(at.clientX, at.clientY, rect, canvas);
  }, []);

  // Make the drawing as wide as the box it is shown in, so a signature isn't
  // stretched. (Setting the size also clears it, so only on opening the pad.)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (signMode !== "draw" || !canvas || !canvas.clientWidth) return;
    canvas.width = canvas.clientWidth;
    setSigned(false);
  }, [signMode]);

  // Block page scroll for the whole stroke. Attaching this at the DOCUMENT
  // level on touch-start (before the first touch-move) reliably stops iOS
  // panning — canvas-only touch-action:none wasn't enough. Removed on
  // stop/cancel/unmount. Stable ref so add/remove match.
  const preventScroll = useCallback((e: TouchEvent) => e.preventDefault(), []);

  const startDraw = useCallback((e: React.TouchEvent | React.MouseEvent) => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    setIsDrawing(true);
    if ("touches" in e) document.addEventListener("touchmove", preventScroll, { passive: false });
    const { x, y } = getPos(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
  }, [getPos, preventScroll]);

  const draw = useCallback((e: React.TouchEvent | React.MouseEvent) => {
    if (!isDrawing) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const { x, y } = getPos(e);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    // Dark ink on the light pad: the saved PNG prints as-is on the quote PDF
    // (white ink needed a CSS filter to show on paper, which not every
    // browser's print path is guaranteed to honor).
    ctx.strokeStyle = "#1a2440";
    ctx.lineTo(x, y);
    ctx.stroke();
    setSigned(true);
  }, [isDrawing, getPos]);

  const stopDraw = useCallback(() => {
    setIsDrawing(false);
    document.removeEventListener("touchmove", preventScroll);
  }, [preventScroll]);

  // Safety net: if the page unmounts mid-stroke, drop the global scroll-block
  // so the rest of the app can scroll normally again.
  useEffect(() => () => document.removeEventListener("touchmove", preventScroll), [preventScroll]);

  const clearSig = () => {
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx && canvasRef.current) {
      ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      setSigned(false);
    }
  };

  const submitApproval = async (signatureType: "typed" | "canvas", signatureValue: string) => {
    if (!job || !jobId || !signatureValue) return;
    if (sending.current) return;
    sending.current = true;
    setSignError("");
    setSubmittingSig(true);
    try {
      const res = await fetch("/api/jobs/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId, token, signatureType, signatureValue, tier: tiered ? selectedTier : undefined,
          // What THIS page showed — the server refuses the approval if the
          // quote was revised after the page loaded (then we reload).
          scopeFp: scopeFingerprint(savedRooms),
          smsConsent: smsOptIn,
          smsConsentText: smsConsentRef.current?.innerText.replace(/\s+/g, " ").trim() || "",
          shownTotal: tiered && tierTotals ? tierTotals[selectedTier] : (job.total || 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Signed already: usually their own first tap, whose answer got lost.
        // Show them the signed quote, not an error.
        if (data?.already) { window.location.reload(); return; }
        setSignError(res.status < 500 && data?.error ? data.error : "Your approval didn't save. Please try again.");
        sending.current = false;
        setSubmittingSig(false);
        if (data?.stale) setTimeout(() => window.location.reload(), 2500);
        return;
      }
      const stampedDate = new Date().toLocaleDateString();
      // For a tiered quote, lock the accepted total to the picked option so the
      // post-approval display + deposit use it (the server did the same).
      // The server's figure includes approved change orders (2.0 sweep).
      const acceptedTotal = typeof data?.total === "number" ? data.total : tiered && tierTotals ? tierTotals[selectedTier] : job.total;
      // Mirror the server's blob stamps (approval record + picked option) so a
      // PDF downloaded right away prints the approval without a reload.
      let rooms = job.rooms;
      try {
        const blob = tryReadBlob(job.rooms);
        if (blob) {
          if (data?.approval) blob.approval = data.approval;
          if (tiered) blob.acceptedTier = selectedTier;
          rooms = JSON.stringify(blob);
        }
      } catch { /* keep the stale blob — the PDF still prints the signature */ }
      setJob({
        ...job,
        rooms,
        total: acceptedTotal,
        client_signature: signatureValue,
        signature_date: stampedDate,
        approved_at: new Date().toISOString(),
        status: data.status || (job.status === "quoted" ? "accepted" : job.status),
      });
      if (tiered) setAcceptedTier(selectedTier);
    } catch {
      setSignError("We couldn't tell if that saved. Check your signal and tap Approve & Sign again. It only counts once.");
    }
    sending.current = false;
    setSubmittingSig(false);
  };

  const submitTypedSignature = () => {
    const name = typedName.trim();
    if (!name) {
      setSignError("Please type your full name to authorize.");
      return;
    }
    if (!authorized) {
      setSignError("Please tick the authorization box.");
      return;
    }
    submitApproval("typed", name);
  };

  const submitCanvasSignature = () => {
    if (!canvasRef.current) return;
    submitApproval("canvas", canvasRef.current.toDataURL("image/png"));
  };

  const startDeposit = async () => {
    if (!job || !jobId || !org || sending.current) return;
    sending.current = true;
    setPayError("");
    setDepositLoading(true);
    try {
      // Tier-aware: deposit on the customer's picked option, not the stored
      // (Best-scope) job.total. Post-approval job.total already equals this,
      // but compute it explicitly so the deposit can never bill the wrong tier.
      const baseTotal = quotePayTotal({
        status: job.status, signed: !!job.client_signature, total: job.total,
        tierTotal: tiered && tierTotals ? tierTotals[selectedTier] : null,
      });
      // The same plan the button label shows (lib/pay-plan.ts): never more
      // than what's still owed — a deposit already taken is subtracted (and
      // the server clamps to the balance as well). A finished job defaults to
      // the whole balance but the customer can still pick part now.
      const billing = job.status === "complete" || job.status === "invoiced";
      // A bank transfer still clearing counts as paid here (the server agrees).
      const paidNow = Number(job.amount_paid) || 0;
      const { amount, balanceDue: owed } = payPlan({
        total: baseTotal, paid: paidNow + Math.min(Math.max(0, baseTotal - paidNow), bankClearing(job.rooms)), orgDepositPct, billing, pick: depositPick,
      });
      const tipOk = tipAllowed({ tipsEnabled: org.tips_enabled, jobStatus: job.status, payAmount: amount, balance: owed });
      if (amount <= 0) {
        sending.current = false;
        setDepositLoading(false);
        return;
      }
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId,
          property: job.property,
          client: job.client,
          amount,
          orgName: org.name,
          stripeAccountId: org.stripe_account_id,
          tipPct: tipOk ? tipPct : 0,
          saveCard: org.card_on_file_enabled === true && saveCard,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.url) {
        leaveToPay(data.url);
      } else {
        setPayError(res.status < 500 && data?.error ? data.error : "The payment page didn't open. You haven't been charged. Please try again.");
        sending.current = false;
        setDepositLoading(false);
      }
    } catch {
      setPayError("No connection. You haven't been charged. Check your signal and try again.");
      sending.current = false;
      setDepositLoading(false);
    }
  };

  if (loading) {
    return <PublicLoading />;
  }

  if (loadFailed) return <PublicLoadError />;

  if (!job) {
    return (
      <div className="pub" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🔍</div>
          <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: "#ff7a7a", textTransform: "uppercase" }}>Job Not Found</h1>
          <p style={{ color: "#8a8a99", fontSize: 15, marginTop: 8 }}>This link may be invalid or the job has been removed.</p>
        </div>
      </div>
    );
  }

  const hero = STATUS_HERO[job.status] || STATUS_HERO.quoted;
  const nextVisit = visits[0];
  const pct = workOrder.length ? Math.round((completedCount / workOrder.length) * 100) : 0;
  // The customer's selected option drives the headline total + authorize
  // amount before approval; after approval job.total is already the locked
  // accepted total, so the two agree.
  const effectiveTotal = quotePayTotal({
    status: job.status, signed: !!job.client_signature, total: job.total,
    tierTotal: tiered && tierTotals ? tierTotals[selectedTier] : null,
  });
  // The picker is live only while the quote is open (see quotePayTotal).
  const tierChoiceOpen = !job.client_signature && job.status === "quoted";
  // What the deposit button will ACTUALLY charge — clamped to the outstanding
  // balance (same math as startDeposit), so the label can never disagree with
  // the charge for a customer who already paid a deposit.
  const paidToDate = Math.round((Number(job.amount_paid) || 0) * 100) / 100;
  // After the work: a bill for the balance — shown whether or not the
  // customer signed online (owner-entered / verbally approved jobs too).
  const billing = job.status === "complete" || job.status === "invoiced";
  // A bank transfer still clearing is on its way: the customer isn't asked
  // for it again (the checkout route subtracts it the same way).
  const clearing = Math.round(Math.min(Math.max(0, effectiveTotal - paidToDate), bankClearing(job.rooms)) * 100) / 100;
  const plan = payPlan({ total: effectiveTotal, paid: paidToDate + clearing, orgDepositPct, billing, pick: depositPick });
  const { balanceDue, amount: payAmount, remaining: remainingAfterPay } = plan;
  const showTip = tipAllowed({ tipsEnabled: org?.tips_enabled, jobStatus: job.status, payAmount, balance: balanceDue });
  const tipAmount = showTip ? tipCentsFor(Math.round(payAmount * 100), tipPct) / 100 : 0;
  // Paid in full, including up front before the work is done (the job keeps
  // its status until it's completed, so status alone can't say "paid").
  const paidUp = job.status === "paid" || (effectiveTotal > 0 && paidToDate > 0 && effectiveTotal - paidToDate <= 0.009);
  const tag = totalTag({ status: job.status, signed: !!job.client_signature, paidUp });
  const showPayCard = job.total > 0 && job.status !== "paid" && cardsOnline(org) && balanceDue > 0
    && (billing || !!job.client_signature);
  // Only surface the picker when the options actually differ in price — a
  // tiered quote with nothing tagged better/best has three identical totals.
  // The saved tierSplit flag is not required: an older save could leave it
  // false while the lines (or their work-order tasks) are in different options.
  const linesSplit = visibleTiers(quoteRooms.flatMap((rm) => rm?.items || [])).length > 1;
  const showTierPicker = tiered && !sentOnly && !!tierTotals && (tierSplit || linesSplit || tierTotals.best !== tierTotals.base || tierTotals.better !== tierTotals.base);

  // Per-category quote breakdown — the SAME section math as the printed
  // quote (pricing.ts quoteSections: per-trade rate, billed materials).
  // Tiered quote: only the selected option's scope, so the itemized
  // breakdown matches the headline total (options can be exclusive).
  const blobNow = readBlob(job.rooms);
  const today = pricingInputs(org, { minLaborHours: readQuoteSettings(blobNow).minLaborHours });
  const priced = readPricedRates(blobNow, { totalLabor: job.total_labor, minHrs: today.minHrs, defaultRate: today.defaultRate, tradeRates: today.tradeRates });
  const priceIn = pricingInputs(org, { laborRate, priced });
  const breakdown = quoteSections(
    quoteRooms,
    { rate: priceIn.rate, override: laborRate, tradeRates: priceIn.tradeRates, materialTaxPct: matTaxPct, markupPct: priceIn.markupPct },
    (it) => !tiered || itemInTier(it as Room["items"][number], selectedTier),
  ).map((s) => ({ name: s.name, total: s.total, blurb: s.details.slice(0, 3).join(", "), count: s.count, lines: s.lines }));
  // Flat-price quote: list every line with its own price (hours and rate are
  // never shown here either way).
  const flatPrices = flatChoice ?? org?.flat_pricing === true;
  const itemCount = breakdown.reduce((s, b) => s + b.count, 0);
  // What the picked tier changes vs the one before it (Complete vs Essential,
  // Premium vs Complete) — the price cards alone didn't show the difference.
  const tierNameOf = (k: TierKey) => TIER_NAME[k];
  // The tiers worth showing: Essential always, a higher tier only when it
  // changes the scope (Complete with nothing recommended would repeat
  // Essential's price). Falls back to all three if the scope didn't load.
  const allQuoteItems = quoteRooms.flatMap((rm) => rm?.items || []);
  const shownTiers: TierKey[] = allQuoteItems.length ? visibleTiers(allQuoteItems) : [...TIER_KEYS];
  const acceptTier = (k: TierKey) => {
    if (job.client_signature) return;
    setSelectedTier(k);
    setSignError("");
    signCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (signMode === "type") setTimeout(() => nameInputRef.current?.focus({ preventScroll: true }), 350);
  };
  const pickedDelta = showTierPicker
    ? tierDeltas(quoteRooms.flatMap((rm) => rm?.items || [])).find((d) => d.tier === (job.client_signature && acceptedTier ? acceptedTier : selectedTier)) || null
    : null;

  return (
    <div className="pub">
      <div className="pub-wrap">
        {/* Brand header */}
        <div className="bh">
          <div className="logo">
            {org?.logo_url
              ? <img src={org.logo_url} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
              : (org?.name?.[0]?.toUpperCase() || "C")}
          </div>
          <div className="nm">{org?.name || "Job Status"}</div>
          {org?.phone && <div className="ph"><a href={`tel:${org.phone}`} style={{ color: "inherit", display: "inline-block", padding: "10px 12px" }}>{org.phone}</a></div>}
        </div>

        {/* Hero status */}
        <div className="hero" style={{ background: `linear-gradient(135deg, ${hero.color}38, ${hero.color}0d)`, border: `1px solid ${hero.color}66` }}>
          <div className="ic" style={{ background: `${hero.color}33` }}>{hero.icon}</div>
          <div className="st" style={{ color: hero.text }}>{hero.label}</div>
          <div className="ds">{job.status === "scheduled" && nextVisit && !nextVisit.requested ? `You're on the calendar for ${visitText(nextVisit)}` : hero.desc}</div>
        </div>

        {/* Job info */}
        <div className="card">
          <div className="prop">{job.property}</div>
          {/* No job_date here: it's the day the lead/quote was made, and
              next to "Scheduled" customers read it as the appointment. The
              visit line below comes from the schedule instead. */}
          {job.client && <div className="sub">Client: {job.client}</div>}
          {visits.map((v, i) => (
            <div className="sub" key={`${v.date}-${v.time}-${i}`} style={{ color: "#ffe07a" }}>
              📅 {v.requested ? "Requested: " : ""}{visitText(v)}
            </div>
          ))}
        </div>

        {/* Status timeline */}
        <div className="card">
          <div className="lbl">Progress</div>
          <div className="tl">
            {STATUS_STEPS.map((step, i) => {
              const isDone = i <= currentIdx;
              const isCurrent = i === currentIdx;
              const last = i === STATUS_STEPS.length - 1;
              return (
                <div className="step" key={step.key}>
                  <div className="dotcol">
                    <div className="dot" style={{
                      background: revealed && isCurrent ? "#2E75B6" : revealed && isDone ? "#00cc66" : "#1e1e2e",
                      boxShadow: revealed && isCurrent ? "0 0 10px rgba(46,117,182,.6)" : "none",
                      transition: "background .45s cubic-bezier(.2,.8,.2,1), box-shadow .45s ease",
                      transitionDelay: `${0.15 + i * 0.28}s`,
                    }}>
                      {revealed && isDone ? (isCurrent ? step.icon : "✓") : ""}
                    </div>
                    {!last && <div className="ln" style={{ background: revealed && i < currentIdx ? "#00cc66" : "#1e1e2e", transition: "background .5s ease", transitionDelay: `${0.3 + i * 0.28}s` }} />}
                  </div>
                  <div className="tlab" style={{
                    color: revealed && isCurrent ? "#7fb6ff" : revealed && isDone ? "#00cc66" : "#8f8f9e",
                    fontFamily: isCurrent ? "Oswald, sans-serif" : undefined,
                    fontWeight: isCurrent ? 700 : 400,
                    transition: "color .45s ease",
                    transitionDelay: `${0.2 + i * 0.28}s`,
                  }}>
                    {step.label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Work progress */}
        {workOrder.length > 0 && (
          <div className="card">
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7 }}>
              <div className="lbl" style={{ margin: 0 }}>Work progress</div>
              <span style={{ fontFamily: "Oswald, sans-serif", color: pct === 100 ? "#3ee08f" : "#7fb6ff", fontSize: 14 }}>{pct}%</span>
            </div>
            <div className="bar"><i style={{ width: revealed ? `${pct}%` : "0%", background: pct === 100 ? "#00cc66" : "#2E75B6", transition: "width 1.1s cubic-bezier(.2,.8,.2,1) .5s" }} /></div>
            <div style={{ marginTop: 11 }}>
              {workOrder.map((w, i) => (
                <div className="wo" key={i}>
                  <span className="tick" style={w.done ? { background: "rgba(0,204,102,.2)" } : { border: "1.5px solid #2a2a3a" }}>{w.done ? "✅" : ""}</span>
                  <span style={w.done ? { opacity: 0.55, textDecoration: "line-through" } : undefined}>
                    <b style={{ color: "#7fb6ff" }}>{w.room}</b> — {w.detail}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Quote breakdown — per-category scope + cost (mirrors the PDF) */}
        {breakdown.length > 0 && (
          <div className="card">
            <div className="lbl">Quote breakdown{itemCount > 0 ? ` · ${itemCount} item${itemCount === 1 ? "" : "s"}` : ""}</div>
            {flatPrices ? breakdown.map((b, i) => (
              <div key={i} style={{ marginTop: i ? 10 : 4 }}>
                <b style={{ color: "#7fb6ff", fontSize: 14 }}>{b.name}</b>
                {b.lines.map((ln, j) => (
                  <div className="wo" key={j} style={{ alignItems: "flex-start" }}>
                    <span style={{ flex: 1, color: "#cfd2da", lineHeight: 1.35 }}>{ln.detail}</span>
                    <span style={{ fontFamily: "Oswald, sans-serif", marginLeft: 8, flexShrink: 0 }}>{usd(ln.price)}</span>
                  </div>
                ))}
              </div>
            )) : breakdown.map((b, i) => (
              <div className="wo" key={i}>
                <b style={{ color: "#7fb6ff", minWidth: 84, display: "inline-block", flexShrink: 0 }}>{b.name}</b>
                <span style={{ flex: 1, color: "#cfd2da", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.blurb}</span>
                <span style={{ fontFamily: "Oswald, sans-serif", marginLeft: 8, flexShrink: 0 }}>{usd(b.total)}</span>
              </div>
            ))}
          </div>
        )}

        {/* Three-tier quote: the tiers side by side, Complete highlighted as
            recommended, an Accept button on each (cumulative scopes). */}
        {showTierPicker && tierTotals && (
          <div className="card">
            <div className="lbl">Choose your option</div>
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${shownTiers.length}, minmax(0, 1fr))`, gap: 8, paddingTop: 6 }}>
              {shownTiers.map((key) => {
                // Three columns on a phone leave about 95px: a price like
                // $128,450.50 ran into the card's edges at full size.
                const longest = Math.max(...shownTiers.map((k) => usd(tierTotals[k]).length));
                const priceSize = shownTiers.length < 3 || longest <= 9 ? 20 : longest === 10 ? 18 : 16;
                const hue = key === "base" ? "#6b6b7a" : key === "better" ? "#2E75B6" : "#9d4edd";
                const locked = !tierChoiceOpen;
                const isSel = (locked ? acceptedTier : selectedTier) === key;
                const isRec = key === RECOMMENDED_TIER;
                const count = allQuoteItems.filter((it) => itemInTier(it, key)).length;
                return (
                  <div
                    key={key}
                    role="button"
                    tabIndex={locked ? -1 : 0}
                    onClick={() => !locked && setSelectedTier(key)}
                    onKeyDown={(e) => { if (!locked && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setSelectedTier(key); } }}
                    style={{
                      position: "relative", display: "flex", flexDirection: "column", alignItems: "center",
                      textAlign: "center", padding: isRec ? "18px 6px 10px" : "12px 6px 10px", borderRadius: 12, minWidth: 0,
                      cursor: locked ? "default" : "pointer",
                      border: isSel ? `2px solid ${hue}` : isRec ? `1px solid ${hue}` : "1px solid #1e1e2e",
                      background: isSel ? `${hue}22` : isRec ? `${hue}12` : "#0d0d15",
                      boxShadow: isRec && !locked ? `0 0 14px ${hue}44` : "none",
                      opacity: locked && !isSel ? 0.45 : 1,
                    }}
                  >
                    {isRec && !locked && (
                      <div style={{ position: "absolute", top: -9, left: "50%", transform: "translateX(-50%)", background: hue, color: "#fff", fontSize: 12, fontWeight: 700, letterSpacing: ".01em", textTransform: "uppercase", borderRadius: 6, padding: "1px 6px", whiteSpace: "nowrap" }}>
                        Recommended
                      </div>
                    )}
                    <div style={{ fontFamily: "Oswald, sans-serif", fontSize: 14, textTransform: "uppercase", letterSpacing: ".04em", color: readableOnDark(hue), fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}>{TIER_NAME[key]}</div>
                    <div style={{ fontFamily: "Oswald, sans-serif", fontSize: priceSize, fontWeight: 700, color: "#fff", marginTop: 4 }}>{usd(tierTotals[key])}</div>
                    {count > 0 && <div style={{ fontSize: 12.5, color: "#8a8a99", marginTop: 2 }}>{count} item{count === 1 ? "" : "s"}</div>}
                    {locked ? (
                      isSel && <div style={{ fontSize: 12.5, color: readableOnDark(hue), marginTop: 6 }}>✓ Accepted</div>
                    ) : (
                      <button
                        onClick={(e) => { e.stopPropagation(); acceptTier(key); }}
                        style={{
                          marginTop: 8, width: "100%", padding: "8px 0", borderRadius: 8,
                          fontFamily: "Oswald, sans-serif", fontSize: 14, textTransform: "uppercase", letterSpacing: ".05em",
                          border: `1px solid ${hue}`, cursor: "pointer",
                          background: isSel ? hue : "transparent", color: isSel ? "#fff" : readableOnDark(hue),
                        }}
                      >
                        Accept
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {pickedDelta && (() => {
              const d = pickedDelta;
              const kept = d.prev ? d.items.length - d.added.length : 0;
              const heading = !d.prev
                ? `${tierNameOf(d.tier)} includes`
                : !d.added.length && !d.removed.length
                  ? `Same scope as ${tierNameOf(d.prev)}`
                  : !d.removed.length
                    ? `Everything in ${tierNameOf(d.prev)}, plus`
                    : kept > 0 ? `${tierNameOf(d.prev)} scope, with these changes` : `${tierNameOf(d.tier)} includes`;
              const mark = d.prev && kept > 0;
              return (
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 13, color: "#cfd2da", fontWeight: 700, marginBottom: 4 }}>{heading}</div>
                  {d.added.map((it, i) => (
                    <div className="wo" key={`a${i}`}>
                      {mark && <span style={{ color: "#3ee08f", fontWeight: 700, width: 12, flexShrink: 0 }}>+</span>}
                      <span style={{ color: "#cfd2da" }}>{it.detail}</span>
                    </div>
                  ))}
                  {kept > 0 && d.removed.map((it, i) => (
                    <div className="wo" key={`r${i}`}>
                      <span style={{ color: "#ff6b6b", fontWeight: 700, width: 12, flexShrink: 0 }}>−</span>
                      <span style={{ color: "#8a8a99", textDecoration: "line-through" }}>{it.detail}</span>
                    </div>
                  ))}
                </div>
              );
            })()}
            {!job.client_signature && (
              <div style={{ fontSize: 13, color: "#8a8a99", marginTop: 8, textAlign: "center" }}>
                Tap a tier to see what it includes, then Accept and sign below.
              </div>
            )}
          </div>
        )}

        {/* Total */}
        {job.total > 0 && (
          <div className="total">
            <div style={{ minWidth: 0 }}>
              <div className="lbl" style={{ margin: 0, color: "#3ee08f" }}>{!paidUp && showTierPicker ? `${TIER_NAME[job.client_signature && acceptedTier ? acceptedTier : selectedTier]} Option` : tag.label}</div>
              <div className="n">{usd(effectiveTotal)}</div>
              {discount && (
                <div style={{ fontSize: 14, color: "#3ee08f", marginTop: 3 }}>
                  ✓ {discount.label && discount.label.trim()
                    ? discount.label.trim()
                    : (discount.type === "percent"
                        ? `${discount.value}% discount applied`
                        : `${usd(discount.value)} discount applied`)}
                </div>
              )}
            </div>
            <span className="chip" style={{ background: "rgba(0,204,102,.16)", color: "#3ee08f" }}>{tag.chip}</span>
          </div>
        )}

        {/* What the price assumes — questions the handyman couldn't confirm. */}
        {job.total > 0 && assumptions.length > 0 && !paidUp && (
          <div className="card">
            <div className="lbl">This price assumes</div>
            {assumptions.map((a, i) => (
              <div className="wo" key={i}><span style={{ color: "#cfd2da" }}>{a}</span></div>
            ))}
            <div style={{ fontSize: 13, color: "#8a8a99", marginTop: 8 }}>
              If any of these is different, let us know and we&apos;ll update the price before work starts.
            </div>
          </div>
        )}

        {/* Download the full quote PDF — same estimate the contractor sends
            (shared builder with the customer portal's Documents section). */}
        {job.total > 0 && (
          <button className="btn ghost" onClick={() => openJobQuotePdf(job, org)} style={{ marginBottom: 13 }}>
            <Icon name="download" size={16} /> Download Quote (PDF)
          </button>
        )}

        {/* Extra work found during the job: approve or decline it here. */}
        <StatusChangeOrders jobId={job.id} token={token} rooms={job.rooms} orgName={org?.name || "Your contractor"} defaultName={job.client || ""} total={Number(job.total) || 0} />

        {/* Signature + approval */}
        <div className="card" ref={signCardRef} style={{ scrollMarginTop: 12 }}>
          <div className="lbl">Approve &amp; Sign</div>

          {job.client_signature ? (
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: 14, color: "#3ee08f", marginBottom: 6 }}>✅ Approved on {job.approved_at && !Number.isNaN(Date.parse(job.approved_at)) ? new Date(job.approved_at).toLocaleDateString() : job.signature_date}</div>
              {/* Canvas signatures are data URLs (start with "data:");
                  typed signatures are plain strings — render each
                  appropriately. */}
              {job.client_signature.startsWith("data:") ? (
                // The filter turns old white-ink signatures dark. It must not sit on
                // the element with the background, or the whole box goes black.
                <div style={{ display: "inline-block", maxWidth: "100%", border: "1px solid #1e1e2e", borderRadius: 8, background: "#f7f7f2" }}>
                  <img src={job.client_signature} alt="Signature" style={{ display: "block", maxWidth: "100%", height: 60, objectFit: "contain", filter: "brightness(0)" }} />
                </div>
              ) : (
                <div style={{ fontFamily: "Caveat, cursive, Georgia, serif", fontSize: 28, color: "#f1f2f6", padding: "10px 6px", border: "1px solid #1e1e2e", borderRadius: 8, background: "#0d0d15" }}>
                  {job.client_signature}
                </div>
              )}
            </div>
          ) : (job as { archived?: boolean }).archived ? (
            // Archived by the business (replaced or closed): not signable.
            <div style={{ fontSize: 14, color: "#8a8a99", textAlign: "center", padding: "6px 0" }}>
              This quote is no longer active. Please contact us for an updated quote.
            </div>
          ) : job.status === "lead" ? (
            // A request that hasn't been quoted yet — nothing to approve.
            <div style={{ fontSize: 14, color: "#8a8a99", textAlign: "center", padding: "6px 0" }}>
              Your quote isn&apos;t ready yet — you&apos;ll be able to review and approve it here once it&apos;s sent.
            </div>
          ) : (
            <>
              {/* Optional text-message consent (A2P 10DLC) — its own box,
                  unchecked, never required to approve. A customer who
                  already opted in on the website sees a note instead. */}
              {smsConsentGranted(job.rooms) ? (
                <div style={{ fontSize: 14, color: "#8a8a99", marginBottom: 11 }}>
                  You&apos;re set to get texts about this job. Reply STOP anytime to opt out.
                </div>
              ) : (
                <label ref={smsConsentRef} style={{ display: "flex", alignItems: "flex-start", gap: 9, cursor: "pointer", fontSize: 14, lineHeight: 1.5, color: "#8a8a99", marginBottom: 13 }}>
                  <input type="checkbox" checked={smsOptIn} onChange={(e) => setSmsOptIn(e.target.checked)} style={{ marginTop: 2, cursor: "pointer", flexShrink: 0, width: 22, height: 22, minHeight: 0, padding: 0 }} />
                  <span>
                    <b style={{ color: "#c9c9d6" }}>(Optional)</b> Yes, send me text messages from {org?.name || "this business"} about this job: appointment and arrival updates, invoices and payment links, customer-portal login links, and a review request after the job. Message frequency varies. Msg &amp; data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.
                    {(org?.privacy_url || org?.sms_terms_url) && " "}
                    {org?.privacy_url && <a href={org.privacy_url} target="_blank" rel="noopener noreferrer" style={{ color: "#6fa8ff" }}>Privacy Policy</a>}
                    {org?.privacy_url && org?.sms_terms_url && " · "}
                    {org?.sms_terms_url && <a href={org.sms_terms_url} target="_blank" rel="noopener noreferrer" style={{ color: "#6fa8ff" }}>Terms of Service</a>}
                  </span>
                </label>
              )}
              {/* Mode toggle */}
              <div style={{ display: "flex", gap: 4, marginBottom: 11, background: "#0d0d15", borderRadius: 10, padding: 3 }}>
                {(["type", "draw"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => { setSignMode(m); setSignError(""); }}
                    aria-pressed={signMode === m}
                    style={{
                      flex: 1, padding: "8px 0", borderRadius: 8, fontSize: 14.5,
                      fontFamily: "Oswald, sans-serif", textTransform: "uppercase", letterSpacing: ".05em",
                      background: signMode === m ? "#2E75B6" : "transparent",
                      color: signMode === m ? "#fff" : "#8a8a99",
                      border: "none", cursor: "pointer",
                    }}
                  >
                    {m === "type" ? "Type name" : "Draw"}
                  </button>
                ))}
              </div>

              {signMode === "type" ? (
                <div>
                  <input
                    ref={nameInputRef}
                    className="in"
                    value={typedName}
                    onChange={(e) => setTypedName(e.target.value)}
                    placeholder="Type your full name"
                    aria-label="Your full name"
                    autoComplete="name"
                    maxLength={100}
                    style={{ fontSize: 18 }}
                  />
                  <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer", fontSize: 14, color: "#8a8a99", marginBottom: 11 }}>
                    <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} style={{ marginTop: 2, cursor: "pointer", flexShrink: 0, width: 22, height: 22, minHeight: 0, padding: 0 }} />
                    <span>I authorize {org?.name || "this contractor"} to perform the {showTierPicker ? `${TIER_NAME[selectedTier]} option` : "work"} described above for {usd(effectiveTotal)}.</span>
                  </label>
                  <button className="btn glow-green" onClick={submitTypedSignature} disabled={!typedName.trim() || !authorized || submittingSig}>
                    <Icon name="check" size={17} /> {submittingSig ? "Saving…" : "Approve & Sign"}
                  </button>
                </div>
              ) : (
                <div>
                  <div style={{ fontSize: 14, color: "#8a8a99", marginBottom: 6 }}>Draw your signature below to approve this work:</div>
                  <canvas
                    ref={canvasRef}
                    role="img"
                    aria-label="Draw your signature here"
                    width={340}
                    height={100}
                    onMouseDown={startDraw}
                    onMouseMove={draw}
                    onMouseUp={stopDraw}
                    onMouseLeave={stopDraw}
                    onTouchStart={startDraw}
                    onTouchMove={draw}
                    onTouchEnd={stopDraw}
                    onTouchCancel={stopDraw}
                    style={{ width: "100%", height: 100, border: "1px solid #2a2a3a", borderRadius: 11, background: "#f7f7f2", cursor: "crosshair", touchAction: "none" }}
                  />
                  <div className="row" style={{ marginTop: 8, justifyContent: "space-between", alignItems: "center" }}>
                    <button onClick={clearSig} style={{ background: "none", color: "#9a9aa8", fontSize: 15, padding: "0 12px 0 0", textDecoration: "underline", border: "none", cursor: "pointer" }}>Clear</button>
                    <button className="btn glow-green" onClick={submitCanvasSignature} disabled={!signed || submittingSig} style={{ width: "auto", padding: "10px 22px" }}>
                      <Icon name="check" size={16} /> {submittingSig ? "Saving…" : "Approve & Sign"}
                    </button>
                  </div>
                </div>
              )}

              {signError && (
                <div role="alert" style={{ marginTop: 10, padding: "8px 10px", borderRadius: 8, background: "#3a0d0d", border: "1px solid #C00000", fontSize: 14, color: "#ff8888" }}>
                  {signError}
                </div>
              )}
            </>
          )}
        </div>

        {/* Pay card — after approval (or once the work is billed), only if total > 0
            and the contractor has Stripe Connect set up. Before the work: a
            deposit (the default) or the whole thing. After the work: the whole
            balance by default, with a "pay part now" choice when the business
            takes deposits (a payment plan). Amounts: lib/pay-plan.ts. */}
        {clearing > 0 && job.status !== "paid" && (
          <div className="card">
            <div className="lbl">Bank payment on its way</div>
            <p style={{ fontSize: 14, color: "#c9ccd6", lineHeight: 1.5, margin: 0 }}>
              Your bank payment of <b>{usd(clearing)}</b> is clearing. Bank transfers take about 4 business days.
              {balanceDue > 0.009 ? " It's already taken off what you owe below." : " There's nothing more to pay right now."}
            </p>
          </div>
        )}

        {showPayCard && (
          <div className="card">
            <div className="lbl">
              {billing ? (plan.canChoose ? "Pay now" : "Pay your balance") : plan.canChoose ? "Pay deposit" : "Pay now"}
            </div>
            {plan.canChoose && (
              <div style={{ display: "flex", gap: 6, marginBottom: 11 }}>
                {plan.options.map((p) => (
                  <button
                    key={p}
                    onClick={() => setDepositPct(p)}
                    aria-pressed={plan.pct === p}
                    style={{
                      flex: 1, padding: "9px 0", borderRadius: 9, fontSize: 14.5, fontFamily: "Oswald, sans-serif",
                      background: plan.pct === p ? "rgba(46,117,182,.14)" : "transparent",
                      color: plan.pct === p ? "#acd2ff" : "#8a8a99",
                      border: `1px solid ${plan.pct === p ? "rgba(46,117,182,.9)" : "#2a2a3a"}`,
                      cursor: "pointer",
                    }}
                  >
                    {p === 100 ? (billing ? "Pay balance" : "Pay in full") : billing ? `${p}% now` : `${p}% deposit`}
                  </button>
                ))}
              </div>
            )}
            {showTip && (
              <>
                <div style={{ fontSize: 14, color: "#8a8a99", margin: "0 0 6px" }}>Add a tip?</div>
                <div style={{ display: "flex", gap: 6, marginBottom: 11 }}>
                  {[0, ...TIP_PCTS].map((p) => (
                    <button
                      key={p}
                      onClick={() => setTipPct(p)}
                      aria-pressed={tipPct === p}
                      style={{
                        flex: 1, padding: "9px 0", borderRadius: 9, fontSize: 14.5, fontFamily: "Oswald, sans-serif",
                        background: tipPct === p ? "rgba(46,117,182,.14)" : "transparent",
                        color: tipPct === p ? "#acd2ff" : "#8a8a99",
                        border: `1px solid ${tipPct === p ? "rgba(46,117,182,.9)" : "#2a2a3a"}`,
                        cursor: "pointer",
                      }}
                    >
                      {p === 0 ? "No tip" : `${p}%`}
                    </button>
                  ))}
                </div>
              </>
            )}
            <button className="btn glow-gold" onClick={startDeposit} disabled={depositLoading || payAmount <= 0}>
              <Icon name="pay" size={17} /> {depositLoading ? "Redirecting…" : `Pay ${usd(payAmount + tipAmount)} now`}
            </button>
            {tipAmount > 0 && (
              <p style={{ fontSize: 13, color: "#8a8a99", textAlign: "center", margin: "7px 0 0" }}>
                Includes a {usd(tipAmount)} tip. Thank you!
              </p>
            )}
            {org?.card_on_file_enabled && (
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14, color: "#9a9aa8", margin: "10px 0 0", cursor: "pointer", lineHeight: 1.4 }}>
                <input type="checkbox" checked={saveCard} onChange={(e) => setSaveCard(e.target.checked)} style={{ marginTop: 1, width: 22, height: 22, flexShrink: 0, padding: 0 }} />
                <span>(Optional) {cardConsentText(org.name)} Only applies if you pay by card.</span>
              </label>
            )}
            {billing && payError && <p role="alert" style={{ fontSize: 14, color: "#ff8888", textAlign: "center", margin: "9px 0 0" }}>{payError}</p>}
            <p style={{ fontSize: 13, color: "#8f8f9e", textAlign: "center", margin: "9px 0 0" }}>
              {usesDejavoo(org) ? "Secure card checkout." : "Secure checkout via Stripe."}
              {paidToDate > 0 && (billing ? ` ${usd(paidToDate)} already paid of ${usd(effectiveTotal)}.` : ` ${usd(paidToDate)} already paid.`)}
              {clearing > 0 && ` ${usd(clearing)} bank payment clearing.`}
              {remainingAfterPay > 0 && (billing ? ` Remaining ${usd(remainingAfterPay)} still due after this payment.` : ` Remaining ${usd(remainingAfterPay)} due on completion.`)}
            </p>
            {!billing && payError && <p role="alert" style={{ fontSize: 14, color: "#ff8888", textAlign: "center", margin: "9px 0 0" }}>{payError}</p>}
          </div>
        )}

        {/* Footer */}
        <div style={{ textAlign: "center", color: "#8f8f9e", fontSize: 13, marginTop: 16 }}>Powered by Creed HM</div>
      </div>
    </div>
  );
}

export default function StatusPage() {
  return (
    <Suspense fallback={<div className="pub" />}>
      <StatusContent />
    </Suspense>
  );
}
