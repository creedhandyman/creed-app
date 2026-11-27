import type { Room, RoomItem, JobDiscount } from "./types";
import { wrapPrint, openPrint } from "./print-template";
import { resolveTaxMode, type TaxMode } from "./tax";
import { priceCascade, rateForRoom, billedMaterial, quoteSections } from "./pricing";
import { itemInTier, itemTiers, tierMembershipLabel, TIER_NAME, TIER_NAMES, type TierKey } from "./tiers";
import { approvalState, approvalPhrase, type QuoteApproval } from "./approval";
import { estimateDays, planningCrew } from "./job-duration";

interface ExportOptions {
  property: string;
  client: string;
  clientPhone?: string;
  clientEmail?: string;
  rooms: Room[];
  rate: number;
  workers: { id: string; name: string }[];
  /** Ignored — the PDF recomputes labor/material/hour totals from
   *  `rooms` × the current `rate` so a stale saved value (e.g. org rate
   *  changed after the quote was created) doesn't leak into the print.
   *  Kept on the type for backward-compat with existing call sites. */
  grandTotal?: number;
  totalLabor?: number;
  totalMat?: number;
  totalHrs?: number;
  trade?: string;
  jobId?: string;
  orgName?: string;
  orgPhone?: string;
  orgEmail?: string;
  orgLicense?: string;
  orgAddress?: string;
  orgLogo?: string;
  /** Brand accent + optional gradient stop, threaded to the PDF template. */
  accent?: string;
  accent2?: string;
  statusUrl?: string;
  photos?: { url: string; label: string; type: string }[];
  /** AI "proposed finish" before/after pairs (rendered photos flagged
   *  includeInQuote). Rendered as a Now → Done section in the estimate. */
  renders?: { sourceUrl?: string; url: string }[];
  markupPct?: number;
  /** Sales tax the business pays buying materials (%), built into material cost. */
  materialTaxPct?: number;
  taxPct?: number;
  taxAmount?: number;
  tripFee?: number;
  /** Per-quote discount (Feature 1). Rendered as a -$XXX.XX line in the
   *  totals table between Trip Fee and Tax. Null/undefined = none. */
  discount?: JobDiscount | null;
  /** Effective minimum-labor-hours floor. When the sum of line-item
   *  labor hours falls below this, the PDF rebills labor at
   *  `minLaborHours × rate` and adds a "minimum service charge" note
   *  under the labor line. 0 / null / undefined = no floor. */
  minLaborHours?: number | null;
  /** Resolved tax mode for this quote. Caller should pre-resolve the
   *  per-quote override against the org default; the PDF treats this
   *  as authoritative. Defaults to "total" (legacy behavior) when
   *  undefined. */
  taxMode?: TaxMode;
  /** Quote terms shown in the PDF's "Notes & Exclusions" — org settings so the
   *  bottom of the quote reflects this business, not a fixed template.
   *  depositPct 0 = no deposit line. quoteTerms = extra bullets (one per line). */
  depositPct?: number;
  quoteValidDays?: number;
  quoteTerms?: string;
  /** three-tier tiered quote. When true (and some items are tagged
   *  better/best), the PDF renders a compact 3-column "Choose your option"
   *  block with each cumulative option's total + what it adds. tierNames
   *  relabels the Better/Best columns. */
  tieredQuote?: boolean;
  tierNames?: { better: string; best: string };
  /** Crew size picked on the quote (QuoteForge → Crew). Each trade section's
   *  labor line splits its man-hours across this many people. Absent / null
   *  = the per-section guess (2 when a section is over 8 hrs, else 1). Never
   *  changes a dollar amount. */
  crewSize?: number | null;
  /** The AI parse's day estimate (counts dry/cure waits). The PDF's
   *  "Estimated completion" uses the longer of this and hours ÷ crew. */
  estDays?: number | null;
  /** Per-trade labor rates (org.trade_rates parsed) — each trade section
   *  bills at its own rate via the SAME rateForRoom resolver the
   *  QuoteForge preview uses. Callers must OMIT this when the quote has a
   *  per-quote laborRate override (the override, passed as `rate`, is the
   *  rate for every section). Absent = flat `rate` everywhere (legacy). */
  tradeRates?: Record<string, number> | null;
  /** The customer's online approval (quoteApprovalFromJob). When the items
   *  being printed are the ones they signed (approvalState), the signature
   *  prints in the Client Approval slot and the closing block reads
   *  "Estimate Approved". Revised since → unsigned with a note about the
   *  earlier approval; record lost → unsigned with a neutral "on file" note.
   *  Null/undefined = blank signature lines. */
  approval?: QuoteApproval | null;
  /** The quote lines exactly as saved (before readTierRooms filled option tags
   *  in from the work order) — the approval fingerprint is checked against
   *  these. Absent = `rooms`. */
  scopeRooms?: Room[];
  /** Flat-price quote (quote-blob.ts flatPricingFor): every line prints as one
   *  price — no man-hours, labor equations, hourly rates or hour counts
   *  anywhere. Prices are unchanged (hours × rate + billed materials). */
  flatPricing?: boolean;
  /** What the price assumes — clarifying questions the handyman skipped
   *  (quote-questions.ts). Printed as "This price assumes" above the notes. */
  assumptions?: string[];
}

const esc = (s: string) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Most photos the quote PDF shows. Every one is downloaded at its stored size
 *  before the PDF can be saved, so a job with dozens made the PDF take minutes
 *  on a phone (or never finish). */
export const MAX_PDF_PHOTOS = 12;

/** The photos the PDF shows: "before" photos first (they explain the quote),
 *  then the rest in saved order, capped at MAX_PDF_PHOTOS. */
export function pdfPhotos<T extends { type?: string }>(photos: T[]): T[] {
  const before = photos.filter((p) => p.type === "before");
  const rest = photos.filter((p) => p.type !== "before");
  return [...before, ...rest].slice(0, MAX_PDF_PHOTOS);
}

/** Open the customer quote PDF in a new tab (print → Save as PDF). */
export function exportQuotePdf(opts: ExportOptions) {
  const html = buildQuotePdfHtml(opts);
  if (!openPrint(html)) {
    if (typeof window !== "undefined") {
      const toast = (
        window as unknown as { __dbToast?: (m: string, t: "error") => void }
      ).__dbToast;
      if (toast) toast("Allow popups to export PDF", "error");
    }
  }
}

/** The quote PDF as one printable HTML page. Pure (no window), so a server
 *  route can serve it too (the agent API's draft PDF link). */
export function buildQuotePdfHtml(opts: ExportOptions): string {
  const {
    property,
    client,
    rooms,
    rate,
  } = opts;

  const orgName = opts.orgName || "Service Provider";
  const orgPhone = opts.orgPhone || "";
  const orgEmail = opts.orgEmail || "";
  const orgLicense = opts.orgLicense || "";
  const orgAddress = opts.orgAddress || "";
  const orgLogo = opts.orgLogo || "";
  // Only a real hex colour: these go into style attributes and <style> raw.
  const hexOnly = (v?: string) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim() : "");
  const accent = hexOnly(opts.accent) || "#2E75B6";
  const accent2 = hexOnly(opts.accent2) || "#1f5d94";
  const depositPct = typeof opts.depositPct === "number" ? opts.depositPct : 50;
  const validDays = typeof opts.quoteValidDays === "number" && opts.quoteValidDays > 0 ? opts.quoteValidDays : 30;
  const quoteTerms = (opts.quoteTerms || "").trim();
  const assumptions = (opts.assumptions || []).map((a) => String(a || "").trim()).filter(Boolean);
  const clientPhone = opts.clientPhone || "";
  const clientEmail = opts.clientEmail || "";
  const statusUrl = opts.statusUrl || "";
  const photos = opts.photos || [];
  const renders = opts.renders || [];
  const markupPct = opts.markupPct || 0;
  // Sales tax paid buying materials (cost recovery), then markup — the same
  // helper QuoteForge prices with, so printed totals match the screen.
  const materialTaxPct = opts.materialTaxPct || 0;
  const matCost = (raw: number) => billedMaterial(raw, { materialTaxPct, markupPct });
  const matNote = [materialTaxPct > 0 ? `incl. ${materialTaxPct}% sales tax` : "", markupPct > 0 ? `${markupPct}% markup` : ""].filter(Boolean).join(" + ");
  const taxPct = opts.taxPct || 0;
  const tripFee = opts.tripFee || 0;
  const jobId = opts.jobId || "";
  const discount = opts.discount && opts.discount.value > 0 ? opts.discount : null;
  const flat = opts.flatPricing === true;
  const minLaborHours = typeof opts.minLaborHours === "number" && opts.minLaborHours > 0
    ? opts.minLaborHours
    : 0;

  // Recompute totals from the rooms blob using the caller-supplied rate
  // (resolution: per-quote laborRate → current org default → $55). This
  // keeps the per-section labor rows, the SUBTOTAL row, the discount, the
  // tax line, and the Grand Total consistent with each other even when
  // the org's default rate changed AFTER the quote was saved — the saved
  // job.total_labor/job.total would be stale, but the PDF should reflect
  // the LATEST rate at generation time.
  const allItems = rooms.flatMap((r) => r.items);
  const rawTotalHrs = allItems.reduce((s, it) => s + it.laborHrs, 0);
  // Per-room rate (trade rates when supplied, else the flat rate) — the
  // SAME resolver the QuoteForge preview uses, so section rates and the
  // labor total match the screen for orgs with per-trade pricing.
  const tradeRates = opts.tradeRates || null;
  const roomRate = (name: string) => rateForRoom(name, { defaultRate: rate, tradeRates });
  // Raw labor $ at per-room rates (unrounded — the cascade rounds once).
  const rawLabor = rooms.reduce(
    (s, r) => s + r.items.reduce((si, it) => si + it.laborHrs * roomRate(r.name), 0),
    0,
  );
  // Material markup is applied per-item (matching QuoteForge.tm) so the
  // SUBTOTAL value matches the "Material Markup (X%) included in
  // materials" disclaimer below.
  const totalMat = allItems.reduce((s, it) => {
    const raw = it.materials.reduce((ss, m) => ss + (m.c || 0), 0);
    return s + matCost(raw);
  }, 0);

  const discountLabel = discount
    ? (discount.label && discount.label.trim()
        ? discount.label.trim()
        : (discount.type === "percent"
            ? `Discount (${discount.value}%)`
            : `Discount ($${discount.value.toFixed(2)} off)`))
    : "";

  const taxMode = resolveTaxMode(opts.taxMode);
  // Min-labor floor → trip fee → discount → tax → grand total via the
  // SHARED cascade (lib/pricing.ts) — the same function QuoteForge's live
  // preview runs, so the printed totals can't drift from the on-screen
  // ones. AGGREGATE mode: labor rounds to cents and subtotal derives as
  // round(labor + materials), keeping every printed figure self-consistent.
  const cascade = priceCascade({
    laborRaw: rawLabor,
    hoursRaw: rawTotalHrs,
    materials: totalMat,
    rate,
    minHrs: minLaborHours,
    tripFee,
    discount,
    taxPct,
    taxMode,
  });
  const minApplies = cascade.minApplies;
  const totalHrs = cascade.th;
  const totalLabor = cascade.tl;
  const discountAmount = cascade.discountAmount;
  const taxAmount = cascade.taxAmount;
  const taxLabel = cascade.taxLabel;
  const grandTotal = cascade.grandTotal;

  // three-tier options. Each option re-runs the SAME labor/markup/
  // min-floor/discount/tax cascade over ITS OWN item set (membership-based, so
  // options can be mutually exclusive). itemInTier falls back to the legacy
  // cumulative reading for pre-membership quotes.
  const tieredQuote = opts.tieredQuote === true;
  // Names are fixed since three-tier quoting (Essential / Complete / Premium),
  // whatever an older quote saved in opts.tierNames.
  const tierNames = TIER_NAMES;
  // Tier items keep their ROOM (trade bucket) so tier labor bills at the
  // same per-trade rates as the headline.
  type TierPair = { room: string; it: RoomItem };
  const allPairs: TierPair[] = rooms.flatMap((r) => r.items.map((it) => ({ room: r.name, it })));
  const tierItemsOf = (t: TierKey): TierPair[] => allPairs.filter((p) => itemInTier(p.it, t));
  const tierTotalOf = (pairs: TierPair[]): number => {
    const rawHrs = pairs.reduce((s, p) => s + p.it.laborHrs, 0);
    const lab = pairs.reduce((s, p) => s + p.it.laborHrs * roomRate(p.room), 0);
    const mat = pairs.reduce((s, p) => {
      const raw = p.it.materials.reduce((ss, m) => ss + (m.c || 0), 0);
      return s + matCost(raw);
    }, 0);
    // Same shared cascade as the headline — a tier column is just the
    // cascade over its own item set.
    return priceCascade({
      laborRaw: lab,
      hoursRaw: rawHrs,
      materials: mat,
      rate,
      minHrs: minLaborHours,
      tripFee,
      discount,
      taxPct,
      taxMode,
    }).grandTotal;
  };
  // Options differ once any line isn't in all three (a membership split).
  const anySplit = allItems.some((i) => itemTiers(i).length !== 3);
  const showTiers = tieredQuote && anySplit;
  const tierCols = showTiers
    ? [
        { name: TIER_NAME.base, total: tierTotalOf(tierItemsOf("base")), items: tierItemsOf("base") },
        { name: tierNames.better, total: tierTotalOf(tierItemsOf("better")), items: tierItemsOf("better") },
        { name: tierNames.best, total: tierTotalOf(tierItemsOf("best")), items: tierItemsOf("best") },
      ]
    : [];
  // For a tiered quote the options can be mutually exclusive, so the sum of all
  // line items (grandTotal) is NOT a real price. Present a range instead; the
  // customer picks a specific option online.
  const tierColTotals = tierCols.map((c) => c.total);
  const tierMin = showTiers ? Math.min(...tierColTotals) : grandTotal;
  const tierMax = showTiers ? Math.max(...tierColTotals) : grandTotal;
  const tierRange = tierMin === tierMax ? `$${tierMax.toFixed(0)}` : `$${tierMin.toFixed(0)}–$${tierMax.toFixed(0)}`;

  // Customer approval (see approvalState in approval.ts). `signed` = approved
  // AND the items printed below are the ones they signed → their signature
  // prints. `revisedAfter` = the quote changed since → no signature, a note
  // about the earlier approval. `unverified` = approved, but the record of
  // which version was lost → no signature, a neutral "on file" note.
  const approval = opts.approval && opts.approval.signature ? opts.approval : null;
  const approvalAs = approval ? approvalState(approval, opts.scopeRooms ?? rooms, { tiersShown: showTiers }) : null;
  const signed = approvalAs === "signed" ? approval : null;
  const revisedAfter = approvalAs === "revised" ? approval : null;
  const unverified = approvalAs === "unverified" ? approval : null;
  const signedWhen = (a: QuoteApproval) => {
    const d = a.approvedAt ? new Date(a.approvedAt) : null;
    if (d && !Number.isNaN(d.getTime())) {
      return {
        long: d.toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }),
        short: d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      };
    }
    const s = (a.signatureDate || "").trim();
    return { long: s, short: s };
  };
  // The picked three-tier option (tierCols are base, better, best).
  const acceptedIdx = signed?.acceptedTier && showTiers
    ? (["base", "better", "best"] as TierKey[]).indexOf(signed.acceptedTier)
    : -1;
  // What the closing block shows as approved: the recorded approved amount
  // when there is one, else the picked option's / quote's current total.
  const pricedNow = acceptedIdx >= 0 ? tierCols[acceptedIdx].total : showTiers ? null : grandTotal;
  const approvedAmount = signed?.record && signed.record.total > 0 ? signed.record.total : pricedNow;
  // The /status pad now captures dark ink, but signatures drawn before that
  // are white ink on a transparent canvas — invisible on paper as-is.
  // brightness(0) turns any ink color black and keeps the transparency, so
  // both print. Only a strict PNG/WebP data
  // URL is ever put in an <img>; any other data: value (never produced today)
  // prints as "signature on file" rather than as raw base64 text.
  const sigIsDataUrl = !!signed && /^data:/i.test(signed.signature);
  const sigIsImage = sigIsDataUrl && /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(signed!.signature);
  const sigTyped = !!signed && !sigIsDataUrl;
  // A typed name is free text from the customer — clamp what prints.
  const sigName = sigTyped ? signed!.signature.slice(0, 100) : "";
  // How it was approved: online (default) or recorded by the owner for a
  // homeowner who approved in person / by phone / on paper.
  const how = (a: QuoteApproval) => approvalPhrase(a.record);
  const offline = (a: QuoteApproval) => !!a.record?.via && a.record.via !== "online";
  const signerName = (a: QuoteApproval) => (a.record?.signer || (a === signed && sigTyped ? sigName : "")).slice(0, 100);
  const recordedBy = (a: QuoteApproval) => (offline(a) && a.record?.by ? ` — recorded by ${esc(a.record.by)}` : "");

  const tiersHtml = showTiers
    ? `
<h2>${acceptedIdx >= 0 ? "Your Selected Option" : "Choose Your Option"}</h2>
<div class="tier-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:8px">
  ${tierCols
    .map((col, idx) => {
      const hue = idx === 0 ? "#666" : idx === 1 ? accent : "#7a3fb8";
      const picked = idx === acceptedIdx;
      // Essential lists its scope; Complete/Premium list only what CHANGES vs the
      // option before them — three near-identical lists hid the difference.
      const li = (pairs: TierPair[], max: number, mark = "", style = "") =>
        pairs.slice(0, max).map((a) => `<li${style ? ` style="${style}"` : ""}>${mark}${esc(a.it.detail)}</li>`).join("")
        + (pairs.length > max ? `<li>+${pairs.length - max} more</li>` : "");
      const ul = (inner: string, marked = false) => `<ul style="padding-left:${marked ? 2 : 16}px;margin:4px 0 0;font-size:11px;color:#444;line-height:1.5;${marked ? "list-style:none;" : ""}">${inner}</ul>`;
      const sub = (txt: string) => `<div style="font-size:11px;font-weight:700;color:${hue};margin-top:8px">${txt}</div>`;
      let itemsList: string;
      if (!col.items.length) {
        itemsList = `<div style="font-size:11px;color:#888;margin-top:6px">No work in this option</div>`;
      } else if (idx === 0) {
        itemsList = sub("Includes:") + ul(li(col.items, 8));
      } else {
        const prev = tierCols[idx - 1];
        const added = col.items.filter((p) => !prev.items.includes(p));
        const removed = prev.items.filter((p) => !col.items.includes(p));
        const keptAll = removed.length === 0;
        const kept = prev.items.length - removed.length;
        itemsList = !added.length && keptAll
          ? `<div style="font-size:11px;color:#888;margin-top:8px">Same scope as ${esc(prev.name)}</div>`
          : (keptAll
              ? sub(`Everything in ${esc(prev.name)}, plus:`)
              : sub(kept > 0 ? `${esc(prev.name)} scope, with these changes:` : "Includes:"))
            + (added.length ? ul(li(added, 10, kept > 0 || keptAll ? "+ " : ""), kept > 0 || keptAll) : "")
            + (removed.length && kept > 0 ? ul(li(removed, 6, "− ", "color:#999;text-decoration:line-through"), true) : "");
      }
      return `<div class="tier-box" style="border:${picked ? 3 : 2}px solid ${hue};border-radius:10px;padding:12px;${acceptedIdx >= 0 && !picked ? "opacity:.55;" : ""}">
      <div style="font-family:Oswald,sans-serif;font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:${hue};font-weight:700">${esc(col.name)}${picked ? ` <span style="font-size:10px;background:${hue};color:#fff;border-radius:4px;padding:1px 6px;margin-left:4px;letter-spacing:.08em">✓ Selected</span>` : acceptedIdx < 0 && idx === 1 ? ` <span style="font-size:10px;background:${hue};color:#fff;border-radius:4px;padding:1px 6px;margin-left:4px;letter-spacing:.08em">Recommended</span>` : ""}</div>
      <div style="font-family:Oswald,sans-serif;font-size:24px;font-weight:700;color:${hue};margin:4px 0 2px">$${col.total.toFixed(0)}</div>
      <div style="font-size:11px;color:#666">${col.items.length} line item${col.items.length === 1 ? "" : "s"}</div>
      ${itemsList}
    </div>`;
    })
    .join("")}
</div>
<div style="font-size:11px;color:#888;margin-bottom:18px">${acceptedIdx >= 0
    ? `Approved: <b>${esc(tierCols[acceptedIdx].name)}</b>. The other options are shown for reference only; the breakdown that follows is the approved option's work.`
    : "Each option above is a complete, standalone price — pick the one you want. Each option has its own full breakdown after the summary."}</div>
`
    : "";

  const quoteNum = jobId
    ? "QT-" + jobId.slice(0, 6).toUpperCase()
    : "QT-" + Date.now().toString(36).toUpperCase().slice(-6);

  const today = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  // Pre-aggregate rooms by trade category (case-insensitive name match) so
  // multiple Room objects with the same trade — e.g. two "Painting" rooms
  // from different parse batches — collapse into one PDF section. Without
  // this, the breakdown could render the same trade twice and the per-room
  // material dedup wouldn't bridge the gap.
  type Category = { name: string; items: RoomItem[] };
  const byCategory: Record<string, Category> = {};
  const categoryOrder: string[] = [];
  rooms.forEach((rm) => {
    if (rm.items.length === 0) return;
    const key = rm.name.trim().toLowerCase();
    if (!byCategory[key]) {
      byCategory[key] = { name: rm.name, items: [] };
      categoryOrder.push(key);
    }
    byCategory[key].items.push(...rm.items);
  });
  const categories = categoryOrder.map((k) => byCategory[k]);

  // Build summary rows per trade category (one row per category, not per
  // raw Room — so duplicate trade entries fold together).
  // three-tier: the same per-category numbers, but per OPTION, priced
  // exactly like tierTotalOf (per-trade rate, marked-up materials) so each
  // option's column sums to its price once the cascade adjustments row is
  // added. The all-lines summary below never matched any option.
  const optCat = (idx: number, catKey: string) => {
    const pairs = (tierCols[idx]?.items || []).filter((p) => p.room.trim().toLowerCase() === catKey);
    const hrs = pairs.reduce((s, p) => s + p.it.laborHrs, 0);
    const labor = pairs.reduce((s, p) => s + p.it.laborHrs * roomRate(p.room), 0);
    const mat = pairs.reduce((s, p) => {
      const raw = p.it.materials.reduce((ss, m) => ss + (m.c || 0), 0);
      return s + matCost(raw);
    }, 0);
    return { hrs, total: labor + mat, count: pairs.length };
  };
  const optHrs = (idx: number) => (tierCols[idx]?.items || []).reduce((s, p) => s + p.it.laborHrs, 0);

  // Billed materials (purchase tax + markup) so the rows add up to the total.
  // Shared with the customer's quote page (pricing.ts quoteSections).
  const summaryRows = quoteSections(rooms, { rate, tradeRates, materialTaxPct, markupPct })
    .map((s) => ({ name: s.name, hrs: s.hrs, labor: s.labor, mat: s.mat, total: s.total, itemCount: s.count }));

  // Virtual "Minimum service charge" row inserted between per-trade rows
  // and the SUBTOTAL. It bridges the gap between the actual sum of
  // section labors (at per-trade rates = rawLabor) and the floored total
  // (= minLaborHours × rate) so the column-sum math is self-consistent
  // on the printed estimate.
  const minRow = minApplies
    ? (() => {
        const deltaHrs = Math.round((minLaborHours - rawTotalHrs) * 100) / 100;
        const deltaLabor = Math.round((totalLabor - rawLabor) * 100) / 100;
        return { hrs: deltaHrs, labor: deltaLabor };
      })()
    : null;

  // Build detailed breakdown sections — consolidate duplicate materials
  // across ALL items in the category by (normalized name + rounded unit
  // price) so the same SKU from different rooms merges into one row with
  // summed qty, summed total, and a deduped, comma-separated note listing
  // every room/task that needed it. Different SKUs of the same product
  // family ("Wall paint (1 gal)" vs "Wall paint (3 gal)") stay separate
  // because their unit prices differ.
  // Built per item set: the whole quote, or (option quotes) ONE option's lines
  // — then every row belongs to that option, so no option tags, and the
  // section total is that option's (materials marked up like tierTotalOf, so
  // it matches the option's column in the summary).
  const buildBreakdown = (cats: Category[], perOption: boolean): string => {
  let breakdownHtml = "";
  cats.forEach((cat) => {
    const sectionRate = roomRate(cat.name);
    const sectionHrs = cat.items.reduce((s, it) => s + it.laborHrs, 0);
    const sectionLabor = sectionHrs * sectionRate;
    const sectionMat = cat.items.reduce(
      (s, it) => s + matCost(it.materials.reduce((ss, m) => ss + (m.c || 0), 0)),
      0,
    );
    // Marked-up materials, the way option prices are computed (tierTotalOf).
    const optMat = cat.items.reduce((s, it) => {
      const raw = it.materials.reduce((ss, m) => ss + (m.c || 0), 0);
      return s + matCost(raw);
    }, 0);

    const matMap: Record<
      string,
      { n: string; unitPrice: number; qty: number; total: number; notes: string[]; tag: string | null; spec: boolean }
    > = {};
    // Tiered quote: tag lines that aren't in every option ("Better & Best
    // only") so the breakdown shows what each option adds.
    const tagOf = (it: RoomItem) => (showTiers && !perOption ? tierMembershipLabel(it, tierNames) : null);
    const tagHtml = (tag: string | null) => tag
      ? ` <span style="display:inline-block;font-size:10px;font-weight:700;color:#7a3fb8;border:1px solid #7a3fb8;border-radius:4px;padding:0 5px;margin-left:2px;white-space:nowrap">${esc(tag)}</span>`
      : "";
    cat.items.forEach((it) => {
      it.materials.forEach((m) => {
        if (m.c > 0) {
          const matQty = m.qty && m.qty > 0 ? m.qty : 1;
          // unitPrice falls back to c/qty so a lump-sum entry still divides
          // correctly across qty when the AI only set one of the two.
          // Rounded to 2dp so trivial floating-point variance ($30.00 vs
          // $30.0000001) doesn't split rows.
          const matUnit = Math.round(
            (m.unitPrice && m.unitPrice > 0 ? m.unitPrice : m.c / matQty) * 100,
          ) / 100;
          // Normalize the name for keying (trim + lowercase) so casing or
          // trailing-space differences in AI output don't split rows.
          // Display name preserves original casing (first-seen).
          const nameKey = m.n.trim().toLowerCase();
          const tag = tagOf(it);
          // Don't merge the same SKU across lines in different options.
          const key = nameKey + "|" + matUnit + "|" + (tag || "");
          if (matMap[key]) {
            matMap[key].qty += matQty;
            matMap[key].total += m.c;
            if (it.detail && !matMap[key].notes.includes(it.detail))
              matMap[key].notes.push(it.detail);
          } else {
            matMap[key] = {
              n: m.n.trim(),
              unitPrice: matUnit,
              qty: matQty,
              total: m.c,
              notes: it.detail ? [it.detail] : [],
              tag,
              // From the customer's material spec (lib/material-spec.ts).
              spec: !!m.spec?.itemId,
            };
          }
        }
      });
    });
    let matRows = "";
    Object.values(matMap).forEach((m) => {
      const specHtml = m.spec
        ? ` <span style="display:inline-block;font-size:9.5px;font-weight:700;color:#1f5fa8;border:1px solid #1f5fa8;border-radius:4px;padding:0 4px;margin-left:3px;white-space:nowrap">client spec</span>`
        : "";
      matRows += `<tr><td>${esc(m.n)}${specHtml}</td><td class="r">${m.qty}</td><td class="r">$${m.unitPrice.toFixed(2)}</td><td class="r">$${m.total.toFixed(2)}</td><td class="dim">${esc(m.notes.join(", "))}${tagHtml(m.tag)}</td></tr>`;
    });
    // Items with no billable materials never reach matMap, so their scope
    // used to be invisible on the printed quote — a verification-only
    // Plumbing section printed just "Labor only" with nothing telling the
    // client what the charge buys. Give every such task its own row with
    // the same "Room — Task" note the material rows carry.
    const notedDetails = new Set<string>();
    Object.values(matMap).forEach((m) => m.notes.forEach((n) => notedDetails.add(n)));
    cat.items.forEach((it) => {
      if (it.detail && !notedDetails.has(it.detail)) {
        notedDetails.add(it.detail);
        matRows += `<tr><td class="dim">Labor only</td><td class="r dim">—</td><td class="r dim">—</td><td class="r dim">$0.00</td><td class="dim">${esc(it.detail)}${tagHtml(tagOf(it))}</td></tr>`;
      }
    });

    const crewSize = typeof opts.crewSize === "number" && opts.crewSize > 0
      ? Math.round(opts.crewSize)
      : sectionHrs > 8 ? 2 : 1;
    // The printed equation must self-check: show clock hours at whatever
    // precision makes clockHrs × crew equal the printed man-hrs. The old
    // toFixed(1) printed "33.6h × 2 crew = 67.3 man-hrs" (33.65 rounded
    // down), a visible contradiction of the quote's own stated formula.
    const shownHrs = Math.round(sectionHrs * 10) / 10;
    const clockHrs = String(Math.round((shownHrs / crewSize) * 100) / 100);

    if (flat) {
      // One row per line: the work and its price (labor + billed materials).
      const rows = cat.items.map((it) => {
        const price = lineCost(cat.name, it);
        return `<tr><td>${esc(it.detail || "")}${tagHtml(tagOf(it))}</td><td class="r" style="white-space:nowrap">$${price.toFixed(2)}</td></tr>`;
      }).join("");
      const secTotal = cat.items.reduce((s, it) => s + lineCost(cat.name, it), 0);
      breakdownHtml += `
    <div style="margin-bottom:10px">
      <h3>${esc(cat.name)}</h3>
      <table>
        <thead><tr><th>Work</th><th class="r" style="width:100px">Price</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="box" style="background:#f5f7fa;border-radius:6px;padding:6px 12px;font-size:12px;margin-top:4px;color:${accent};font-weight:600">
        <b>${showTiers && !perOption ? "All lines" : "Section Total"}: $${secTotal.toFixed(2)}</b>
        ${showTiers && !perOption ? `<div style="margin-top:3px;font-weight:600">${tierCols.map((c, i) => {
          const o = optCat(i, cat.name.trim().toLowerCase());
          return `${esc(c.name)}: ${o.count ? `$${o.total.toFixed(2)}` : "not included"}`;
        }).join(" &nbsp;·&nbsp; ")}</div>` : ""}
      </div>
    </div>`;
      return;
    }

    breakdownHtml += `
    <div style="margin-bottom:10px">
      <h3>${esc(cat.name)}</h3>
      <table>
        <thead><tr><th>Material</th><th class="r" style="width:50px">Qty</th><th class="r" style="width:80px">Unit Price</th><th class="r" style="width:80px">Total</th><th>Notes</th></tr></thead>
        <tbody>${matRows || '<tr><td colspan="5" class="dim">Labor only</td></tr>'}</tbody>
      </table>
      <div class="box" style="background:#f5f7fa;border-radius:6px;padding:6px 12px;font-size:12px;margin-top:4px;color:${accent};font-weight:600">
        Labor (${clockHrs}h × ${crewSize} crew = ${shownHrs.toFixed(1)} man-hrs @ $${sectionRate}/hr): $${sectionLabor.toFixed(2)}
        &nbsp;·&nbsp; Material: $${(perOption ? optMat : sectionMat).toFixed(2)}${matNote ? ` (${matNote})` : ""}
        &nbsp;·&nbsp; <b>${showTiers && !perOption ? "All lines" : "Section Total"}: $${(sectionLabor + (perOption ? optMat : sectionMat)).toFixed(2)}</b>
        ${showTiers && !perOption ? `<div style="margin-top:3px;font-weight:600">${tierCols.map((c, i) => {
          const o = optCat(i, cat.name.trim().toLowerCase());
          return `${esc(c.name)}: ${o.count ? `$${o.total.toFixed(2)}` : "not included"}`;
        }).join(" &nbsp;·&nbsp; ")}</div>` : ""}
      </div>
    </div>`;
  });
  return breakdownHtml;
  };

  const tierKeys: TierKey[] = ["base", "better", "best"];
  // Line cost the way option prices count it (per-trade rate, marked-up mats).
  const lineCost = (room: string, it: RoomItem) => {
    const raw = it.materials.reduce((ss, m) => ss + (m.c || 0), 0);
    return it.laborHrs * roomRate(room) + matCost(raw);
  };
  const pick = (keep: (it: RoomItem) => boolean) => categories
    .map((c) => ({ name: c.name, items: c.items.filter(keep) }))
    .filter((c) => c.items.length > 0);
  const sumCats = (cats: Category[]) => cats.reduce((s, c) => s + c.items.reduce((ss, it) => ss + lineCost(c.name, it), 0), 0);
  const optHue = (idx: number) => (idx === 0 ? "#666" : idx === 1 ? accent : "#7a3fb8");

  const breakdownHtml = !showTiers
    ? buildBreakdown(categories, false)
    : acceptedIdx >= 0
      // Approved quote: the picked option's complete breakdown only.
      ? (() => {
          const col = tierCols[acceptedIdx];
          const cats = pick((it) => itemInTier(it, tierKeys[acceptedIdx]));
          return `
<h2 style="color:${optHue(acceptedIdx)};border-color:${optHue(acceptedIdx)}">${esc(col.name)} — Breakdown &amp; Costs <span style="float:right">$${col.total.toFixed(2)}</span></h2>
<div class="dim" style="font-size:12px;margin:-4px 0 10px">The approved option's work. The option total also includes any minimum charge, trip fee, discount and tax.</div>
${cats.length ? buildBreakdown(cats, true) : `<div class="dim">No work in this option.</div>`}`;
        })()
      // Not yet approved: shared work ONCE, then just what each option adds.
      : (() => {
          const inAll = (it: RoomItem) => itemTiers(it).length === 3;
          const shared = pick(inAll);
          const sharedSum = sumCats(shared);
          const sharedHtml = shared.length ? `
<h2>Work in Every Option — Breakdown &amp; Costs <span style="float:right">$${sharedSum.toFixed(2)}</span></h2>
<div class="dim" style="font-size:12px;margin:-4px 0 10px">Included no matter which option you choose. Each option below adds its own work to this.</div>
${buildBreakdown(shared, true)}` : "";
          const optionsHtml = tierCols.map((col, idx) => {
            const extra = pick((it) => !inAll(it) && itemInTier(it, tierKeys[idx]));
            const extraSum = sumCats(extra);
            const adj = Math.round((col.total - sharedSum - extraSum) * 100) / 100;
            const hue = optHue(idx);
            const math = [
              shared.length ? `Shared work $${sharedSum.toFixed(2)}` : "",
              `${esc(col.name)} work $${extraSum.toFixed(2)}`,
              Math.abs(adj) >= 0.01 ? `charges, discount &amp; tax ${adj < 0 ? "−" : ""}$${Math.abs(adj).toFixed(2)}` : "",
            ].filter(Boolean).join(" + ").replace("+ charges, discount &amp; tax −", "− charges, discount &amp; tax ");
            return `
<div class="tier-section" style="margin-top:22px">
  <h2 style="color:${hue};border-color:${hue}">${esc(col.name)} — What This Option Adds <span style="float:right">$${col.total.toFixed(2)}</span></h2>
  <div style="font-size:12px;margin:-4px 0 10px;color:${hue};font-weight:600">${math} = <b>$${col.total.toFixed(2)}</b></div>
  ${extra.length ? buildBreakdown(extra, true) : `<div class="dim" style="margin-bottom:12px">No work beyond the shared scope — this option is the work in every option.</div>`}
</div>`;
          }).join("");
          return sharedHtml + optionsHtml;
        })();

  // Subtotal before markup/tax
  const subtotal = cascade.subtotal;

  // Build the licensed-pro exclusion line dynamically. The boilerplate
  // ("electrical panel work, major HVAC, gas lines are NOT included") read
  // wrong on quotes that DID include some of that scope, so list only the
  // categories we don't see in the line items. If everything's covered, drop
  // the bullet entirely.
  const scopeText = categories
    .flatMap((c) =>
      c.items.flatMap((it) => [
        it.detail || "",
        it.comment || "",
        ...(it.materials || []).map((m) => m.n || ""),
      ]),
    )
    .join(" ")
    .toLowerCase();
  const includesPanel = /breaker (panel|box)|electrical panel|sub.?panel|service upgrade|main panel|amperage upgrade|meter base/.test(scopeText);
  const includesHvac = /furnace|condenser|heat pump|mini.?split|evaporator|air handler|new ductwork|ductwork install|hvac (replace|install|new|unit)/.test(scopeText);
  const includesGas = /gas line|gas pipe|gas valve|gas connection|propane line|natural gas/.test(scopeText);
  const excluded: string[] = [];
  if (!includesPanel) excluded.push("electrical panel work");
  if (!includesHvac) excluded.push("major HVAC");
  if (!includesGas) excluded.push("gas lines");
  const licensedDisclaimer = excluded.length
    ? `<li>Items requiring licensed professionals (${excluded.join(", ")}) are NOT included unless noted.</li>`
    : "";

  const body = `
${(client || clientEmail || clientPhone) ? `
<section style="background:#f5f7fa;border-radius:8px;padding:14px 16px;margin-bottom:14px">
  <h4>Client</h4>
  <div style="font-size:14px;font-weight:600;margin-top:2px">${esc(client || "—")}</div>
  ${clientEmail ? `<div style="font-size:12px;color:#666">${esc(clientEmail)}</div>` : ""}
  ${clientPhone ? `<div style="font-size:12px;color:#666">${esc(clientPhone)}</div>` : ""}
</section>
` : ""}

<section class="grid-4" style="margin-bottom:18px">
  <div class="box"><div class="label">Property</div><div class="value">${esc(property || "—")}</div></div>
  <div class="box"><div class="label">Issue Date</div><div class="value">${today}</div></div>
  <div class="box"><div class="label">License No</div><div class="value">${esc(orgLicense || "—")}</div></div>
  ${signed && signedWhen(signed).short
    ? `<div class="box"><div class="label">Approved</div><div class="value">${esc(signedWhen(signed).short)}</div></div>`
    : `<div class="box"><div class="label">Valid For</div><div class="value">${validDays} Days</div></div>`}
</section>

${tiersHtml}

${showTiers ? (() => {
  const cols = tierCols.map((c, i) => ({ name: c.name, total: c.total, hue: i === 0 ? "#666" : i === 1 ? accent : "#7a3fb8", picked: i === acceptedIdx }));
  const catRows = categories.map((cat) => {
    const key = cat.name.trim().toLowerCase();
    return { name: cat.name, per: cols.map((_, i) => optCat(i, key)) };
  });
  const sub = cols.map((_, i) => catRows.reduce((s, r) => s + r.per[i].total, 0));
  const adj = cols.map((c, i) => Math.round((c.total - sub[i]) * 100) / 100);
  const adjParts = [minApplies ? "minimum charge" : "", tripFee > 0 ? "trip fee" : "", discount ? "discount" : "", taxPct > 0 && taxMode !== "none" ? "tax" : ""].filter(Boolean);
  const cell = (v: string, i: number) => `<td class="r" style="${cols[i].picked ? "background:#f3eefb;font-weight:700;" : ""}">${v}</td>`;
  return `
<h2>Estimate Summary by Option</h2>
<table>
  <thead>
    <tr>
      <th>Category</th>
      ${cols.map((c) => `<th class="r" style="width:110px">${esc(c.name)}${c.picked ? " ✓" : ""}</th>`).join("")}
    </tr>
  </thead>
  <tbody>
    ${catRows.map((r) => `<tr><td>${esc(r.name)}</td>${r.per.map((o, i) => cell(o.count ? `$${o.total.toFixed(2)}` : "—", i)).join("")}</tr>`).join("")}
    ${flat ? "" : `<tr class="dim"><td>Labor hours</td>${cols.map((_, i) => cell(optHrs(i).toFixed(1), i)).join("")}</tr>`}
    ${adj.some((a) => Math.abs(a) >= 0.01) ? `<tr class="dim"><td>${adjParts.length ? adjParts.join(", ").replace(/^./, (m) => m.toUpperCase()) : "Adjustments"}</td>${adj.map((a, i) => cell(`${a < 0 ? "-" : ""}$${Math.abs(a).toFixed(2)}`, i)).join("")}</tr>` : ""}
    <tr style="font-weight:700;background:#f0f4f8;border-top:2px solid ${accent};color:${accent}">
      <td>OPTION TOTAL</td>
      ${cols.map((c, i) => cell(`$${c.total.toFixed(2)}`, i)).join("")}
    </tr>
  </tbody>
</table>
<div class="dim" style="font-size:11px;margin:-4px 0 14px">Each column is a complete, standalone price.${matNote ? ` Materials ${matNote.startsWith("incl.") ? matNote : `incl. ${matNote}`} in each section.` : ""}${acceptedIdx >= 0 ? " The breakdown below is the approved option's work." : " The breakdown below lists work shared by every option once, then what each option adds."}</div>`;
})() : flat ? `<h2>Estimate Summary</h2>
<table>
  <thead>
    <tr>
      <th>Category</th>
      <th class="r" style="width:70px">Items</th>
      <th class="r" style="width:110px">Price</th>
    </tr>
  </thead>
  <tbody>
    ${summaryRows.map((r) => `<tr><td>${esc(r.name)}</td><td class="r">${r.itemCount}</td><td class="r">$${r.total.toFixed(2)}</td></tr>`).join("")}
    ${minRow ? `<tr style="color:#666;font-style:italic"><td>Minimum service charge</td><td class="r">—</td><td class="r">$${minRow.labor.toFixed(2)}</td></tr>` : ""}
    <tr style="font-weight:700;background:#f0f4f8;border-top:2px solid ${accent};color:${accent}">
      <td>SUBTOTAL</td>
      <td class="r">${summaryRows.reduce((s, r) => s + r.itemCount, 0)}</td>
      <td class="r">$${subtotal.toFixed(2)}</td>
    </tr>
  </tbody>
</table>

${(tripFee > 0 || taxPct > 0 || discount) ? `
<table style="width:auto;margin-left:auto;font-size:12px;margin-bottom:14px">
  ${tripFee > 0 ? `<tr><td class="dim">Trip Fee</td><td class="r" style="padding-left:24px">$${tripFee.toFixed(2)}</td></tr>` : ""}
  ${discount ? `<tr style="color:#C00000"><td>${esc(discountLabel)}</td><td class="r" style="padding-left:24px">-$${discountAmount.toFixed(2)}</td></tr>` : ""}
  ${taxPct > 0 && taxMode !== "none" ? `<tr><td class="dim">${esc(taxLabel)}</td><td class="r" style="padding-left:24px">$${taxAmount.toFixed(2)}</td></tr>` : ""}
  <tr style="font-weight:700;font-size:16px;color:${accent};font-family:Oswald,sans-serif">
    <td>GRAND TOTAL</td>
    <td class="r" style="padding-left:24px">$${grandTotal.toFixed(2)}</td>
  </tr>
</table>
` : ""}` : `<h2>Estimate Summary</h2>
<table>
  <thead>
    <tr>
      <th>Category</th>
      <th class="r" style="width:80px">Man-Hrs</th>
      <th class="r" style="width:90px">Labor</th>
      <th class="r" style="width:90px">Material</th>
      <th class="r" style="width:100px">Section Total</th>
    </tr>
  </thead>
  <tbody>
    ${summaryRows
      .map(
        (r) =>
          `<tr><td>${esc(r.name)}</td><td class="r">${r.hrs.toFixed(1)}</td><td class="r">$${r.labor.toFixed(2)}</td><td class="r">$${r.mat.toFixed(2)}</td><td class="r">$${r.total.toFixed(2)}</td></tr>`,
      )
      .join("")}
    ${minRow ? `<tr style="color:#666;font-style:italic"><td>Minimum service charge</td><td class="r">${minRow.hrs.toFixed(1)}</td><td class="r">$${minRow.labor.toFixed(2)}</td><td class="r">—</td><td class="r">$${minRow.labor.toFixed(2)}</td></tr>` : ""}
    <tr style="font-weight:700;background:#f0f4f8;border-top:2px solid ${accent};color:${accent}">
      <td>${showTiers ? "ALL QUOTED WORK (reference)" : "SUBTOTAL"}</td>
      <td class="r">${totalHrs.toFixed(1)}</td>
      <td class="r">$${totalLabor.toFixed(2)}</td>
      <td class="r">$${totalMat.toFixed(2)}</td>
      <td class="r">$${subtotal.toFixed(2)}</td>
    </tr>
  </tbody>
</table>

${(markupPct > 0 || materialTaxPct > 0 || taxPct > 0 || tripFee > 0 || discount) ? `
<table style="width:auto;margin-left:auto;font-size:12px;margin-bottom:14px">
  ${materialTaxPct > 0 ? `<tr><td class="dim">Sales tax on materials (${materialTaxPct}%)</td><td class="r" style="padding-left:24px">Included in materials</td></tr>` : ""}
  ${markupPct > 0 ? `<tr><td class="dim">Material Markup (${markupPct}%)</td><td class="r" style="padding-left:24px">Included in materials</td></tr>` : ""}
  ${tripFee > 0 ? `<tr><td class="dim">Trip Fee</td><td class="r" style="padding-left:24px">$${tripFee.toFixed(2)}</td></tr>` : ""}
  ${discount ? `<tr style="color:#C00000"><td>${esc(discountLabel)}</td><td class="r" style="padding-left:24px">-$${discountAmount.toFixed(2)}</td></tr>` : ""}
  ${taxPct > 0 && taxMode !== "none" ? `<tr><td class="dim">${esc(taxLabel)}</td><td class="r" style="padding-left:24px">$${taxAmount.toFixed(2)}</td></tr>` : ""}
  <tr style="font-weight:700;font-size:16px;color:${accent};font-family:Oswald,sans-serif">
    <td>${showTiers ? (acceptedIdx >= 0 ? "APPROVED OPTION" : "OPTIONS") : "GRAND TOTAL"}</td>
    <td class="r" style="padding-left:24px">${showTiers ? (acceptedIdx >= 0 && approvedAmount !== null ? `$${approvedAmount.toFixed(2)}` : tierRange) : `$${grandTotal.toFixed(2)}`}</td>
  </tr>
</table>
` : ""}`}

${(() => {
  // Estimated completion — same math as the editor's hint (lib/job-duration).
  if (showTiers) {
    const per = tierCols.map((c, i) => ({ name: c.name, hrs: optHrs(i), days: estimateDays(optHrs(i), opts.crewSize, opts.estDays) }));
    if (!per.some((p) => p.days)) return "";
    return `<div class="box" style="background:#f5f7fa;border-left:4px solid ${accent};border-radius:6px;padding:8px 12px;margin:0 0 14px;font-size:13px">
  <b style="color:${accent}">Estimated completion</b>
  <span class="dim"> · ${per.map((p) => `${esc(p.name)}: about ${p.days} working day${p.days > 1 ? "s" : ""}${flat ? "" : ` (${p.hrs.toFixed(1)} hrs, crew of ${planningCrew(p.hrs, opts.crewSize)})`}`).join(" · ")}</span>
  <div class="dim" style="font-size:11px;margin-top:2px">Start date set when scheduled. Weather, material availability, inspections and drying times can extend this.</div>
</div>`;
  }
  const days = estimateDays(totalHrs, opts.crewSize, opts.estDays);
  if (!days) return "";
  const crew = planningCrew(totalHrs, opts.crewSize);
  return `<div class="box" style="background:#f5f7fa;border-left:4px solid ${accent};border-radius:6px;padding:8px 12px;margin:0 0 14px;font-size:13px">
  <b style="color:${accent}">Estimated completion: about ${days} working day${days > 1 ? "s" : ""}</b>
  ${flat ? "" : `<span class="dim"> · crew of ${crew} · ${totalHrs.toFixed(1)} labor hours</span>`}
  <div class="dim" style="font-size:11px;margin-top:2px">Start date set when scheduled. Weather, material availability, inspections and drying times can extend this.</div>
</div>`;
})()}

${showTiers ? "" : "<h2>Project Breakdown &amp; Costs</h2>"}
${breakdownHtml}

${photos.length > 0 ? `
<h2>Project Photos</h2>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:${photos.length > MAX_PDF_PHOTOS ? 6 : 16}px;page-break-inside:avoid">
  ${pdfPhotos(photos)
    .map(
      (p) =>
        `<div style="text-align:center"><img src="${esc(p.url)}" alt="" style="width:100%;height:130px;object-fit:cover;border-radius:6px;border:1px solid #ddd" /></div>`,
    )
    .join("")}
</div>
${photos.length > MAX_PDF_PHOTOS ? `<div class="dim" style="font-size:11px;margin-bottom:16px">Showing ${MAX_PDF_PHOTOS} of ${photos.length} photos.</div>` : ""}
` : ""}

${renders.length > 0 ? `
<h2>Proposed Finish</h2>
<div style="font-size:12px;color:#666;margin-bottom:8px">AI preview of the completed work, generated from this estimate's scope.</div>
${renders
  .map(
    (r) => `
<div style="display:grid;grid-template-columns:${r.sourceUrl ? "1fr 1fr" : "1fr"};gap:8px;margin-bottom:12px;page-break-inside:avoid">
  ${r.sourceUrl ? `<div style="text-align:center"><div style="font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#888;margin-bottom:3px">Now</div><img src="${esc(r.sourceUrl)}" alt="" style="width:100%;height:170px;object-fit:cover;border-radius:6px;border:1px solid #ddd" /></div>` : ""}
  <div style="text-align:center"><div style="font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:${accent};margin-bottom:3px">Done</div><img src="${esc(r.url)}" alt="" style="width:100%;height:170px;object-fit:cover;border-radius:6px;border:1px solid ${accent}" /></div>
</div>`,
  )
  .join("")}
` : ""}

${assumptions.length ? `<h2>This Price Assumes</h2>
<div style="font-size:12px;color:#444;line-height:1.8;page-break-inside:avoid">
  <ul style="padding-left:20px">
    ${assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}
  </ul>
  <div style="font-size:11px;color:#777">If any of these is different, let us know and we will update the price before work starts.</div>
</div>
` : ""}
<h2>Notes &amp; Exclusions</h2>
<div style="font-size:12px;color:#444;line-height:1.8">
  <ul style="padding-left:20px">
    ${flat ? "<li>Each line is a flat price that includes its labor and materials.</li>" : `<li>${(() => {
      // With per-trade rates in play, name each section's rate instead of
      // printing one flat figure that no section line matches.
      const catRates = categories.map((c) => ({ n: c.name, r: roomRate(c.name) }));
      const mixed = catRates.some((c) => c.r !== rate);
      return mixed
        ? `Labor rates by trade: <b>${catRates.map((c) => `${esc(c.n)} $${c.r}/hr`).join(" · ")}</b>. Man-hours = clock hours × crew size (2-man crew tasks billed at 2× clock time).`
        : `Labor rate: <b>$${rate}.00/man-hour</b>. Man-hours = clock hours × crew size (2-man crew tasks billed at 2× clock time).`;
    })()}</li>`}
    ${minRow ? (flat
      ? `<li><b>Minimum service charge applied.</b> Small jobs carry a minimum charge to cover trip time and overhead.</li>`
      : `<li><b>Minimum service charge applied — ${minLaborHours} hr min.</b> Actual labor on this scope is ${rawTotalHrs.toFixed(2)} hr; quotes never bill less than ${minLaborHours} hr to cover trip time and overhead.</li>`) : ""}
    ${flat ? "" : `<li>Materials priced at current Home Depot/Lowe's retail. All material quantities and unit prices listed per line item above.</li>`}
    <li>Quote valid <b>${validDays} days</b> from issue date.${depositPct > 0 ? ` <b>${depositPct}% deposit</b> to begin; balance due on completion.` : " Payment due on completion."}</li>
    <li>Any unforeseen conditions (mold, hidden water damage, structural issues) will be documented and quoted as a separate change order before proceeding.</li>
    ${licensedDisclaimer}
    ${quoteTerms ? quoteTerms.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join("") : ""}
  </ul>
</div>

<section style="background:linear-gradient(135deg,#f0f4f8 0%,#e8eef5 100%);border:2px solid ${accent};border-radius:12px;padding:20px 24px;margin-top:22px;text-align:center;page-break-inside:avoid">
  ${signed ? `
  <h3 style="font-family:Oswald,sans-serif;font-size:16px;color:#1b7a3d;text-transform:uppercase;margin:0 0 8px;letter-spacing:.08em">✓ Estimate Approved</h3>
  ${acceptedIdx >= 0 ? `<div style="font-size:13px;color:#444;font-weight:600">Selected option: ${esc(tierCols[acceptedIdx].name)}</div>` : ""}
  <div style="font-family:Oswald,sans-serif;font-size:32px;font-weight:700;color:${accent};margin:8px 0">${approvedAmount !== null ? `$${approvedAmount.toFixed(2)}` : tierRange}</div>
  ${approvedAmount !== null && pricedNow !== null && Math.abs(approvedAmount - pricedNow) >= 1 ? `<div style="font-size:11px;color:#888;margin-top:-4px">Approved amount · line items as priced today: $${pricedNow.toFixed(2)}</div>` : ""}
  <div style="font-size:12px;color:#444;line-height:1.9">
    <div>${how(signed)}${signerName(signed) ? ` — <b>${esc(signerName(signed))}</b>` : ""}${signedWhen(signed).long ? ` on ${esc(signedWhen(signed).long)}` : ""}${recordedBy(signed)}</div>
    ${statusUrl ? `<div>🔗 <b>View online:</b> <a href="${esc(statusUrl)}" style="color:${accent}">${esc(statusUrl)}</a></div>` : ""}` : `
  <h3 style="font-family:Oswald,sans-serif;font-size:16px;color:${accent};text-transform:uppercase;margin:0 0 8px;letter-spacing:.08em">${revisedAfter ? "Revised Estimate" : unverified ? "Estimate Approved" : showTiers ? "Choose Your Option" : "Accept This Estimate"}</h3>
  <div style="font-family:Oswald,sans-serif;font-size:32px;font-weight:700;color:${accent};margin:8px 0">${showTiers ? tierRange : `$${grandTotal.toFixed(2)}`}</div>
  <div style="font-size:12px;color:#444;line-height:1.9">
    ${unverified ? `<div>${how(unverified)}${signedWhen(unverified).long ? ` on ${esc(signedWhen(unverified).long)}` : ""}</div>` : ""}
    ${statusUrl ? `<div>🔗 <b>${approval ? "View online" : "View &amp; approve online"}:</b> <a href="${esc(statusUrl)}" style="color:${accent}">${esc(statusUrl)}</a></div>` : ""}
    ${revisedAfter ? `<div>Contact ${esc(orgName)} to approve this revised version.</div>` : ""}`}
    ${orgPhone ? `<div>☎ <b>Call:</b> ${esc(orgPhone)}</div>` : ""}
    ${orgEmail ? `<div>✉ <b>Email:</b> ${esc(orgEmail)}</div>` : ""}
  </div>
  <div style="font-size:11px;color:#888;margin-top:8px">Reference: ${quoteNum}</div>
</section>

${signed ? `
<div class="sig-row" style="align-items:flex-end;page-break-inside:avoid">
  <div class="sig-line">Authorized Signature &nbsp; / &nbsp; Date</div>
  <div style="flex:1;min-width:0">
    <div style="height:64px;display:flex;align-items:flex-end;justify-content:center;overflow:hidden;padding-bottom:2px">
      ${sigIsImage
        ? `<img src="${esc(signed.signature)}" alt="Client signature" style="max-height:62px;max-width:100%;object-fit:contain;filter:brightness(0)" />`
        : !sigTyped
        ? `<span style="font-size:12px;color:#666;font-style:italic">Signature on file</span>`
        : `<span style="font-family:'Segoe Script','Brush Script MT','Snell Roundhand','Apple Chancery',cursive;font-size:26px;line-height:1.2;color:#1a2440;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%">${esc(sigName)}</span>`}
    </div>
    <div class="sig-line">Client Approval &nbsp; / &nbsp; ${signedWhen(signed).short ? esc(signedWhen(signed).short) : "Date"}</div>
  </div>
</div>
<div style="font-size:10px;color:#888;text-align:right;margin-top:4px">${offline(signed)
  ? `${how(signed)}${sigTyped ? " (name recorded)" : " (signed on screen)"}${signedWhen(signed).long ? ` on ${esc(signedWhen(signed).long)}` : ""}${recordedBy(signed)}.`
  : `Client signed electronically${sigTyped ? " (typed name)" : ""}${signedWhen(signed).long ? ` on ${esc(signedWhen(signed).long)}` : ""}.`}</div>
` : `
${revisedAfter ? `<div style="font-size:11px;color:#8a5a00;background:#fff7e6;border:1px solid #f0d9a8;border-radius:6px;padding:8px 12px;margin-top:18px;page-break-inside:avoid">An earlier version of this estimate was ${how(revisedAfter).replace(/^Approved/, "approved")}${signedWhen(revisedAfter).long ? ` on ${esc(signedWhen(revisedAfter).long)}` : ""}. It has been revised since, so that approval isn't applied to this version.</div>` : ""}
${unverified ? `<div style="font-size:11px;color:#555;background:#f5f7fa;border:1px solid #dde3ea;border-radius:6px;padding:8px 12px;margin-top:18px;page-break-inside:avoid">${how(unverified)}${signedWhen(unverified).long ? ` on ${esc(signedWhen(unverified).long)}` : ""} — the client's signature is on file with ${esc(orgName)}.</div>` : ""}
<div class="sig-row">
  <div class="sig-line">Authorized Signature &nbsp; / &nbsp; Date</div>
  <div class="sig-line">Client Approval &nbsp; / &nbsp; Date</div>
</div>
`}
`;

  return wrapPrint(
    {
      orgName,
      orgPhone,
      orgEmail,
      orgAddress,
      orgLicense,
      orgLogo,
      accent,
      accent2,
      docTitle: "Estimate",
      docNumber: quoteNum,
      docDate: today,
      docSubtitle: property,
    },
    body,
  );
}
