/**
 * Deterministic quote review — the nets under the AI quote prompt.
 *
 * Built from the Emporia make-ready review (Keyrenter, QT-E923A1,
 * Dec 2026). The AI draft shipped with:
 *   • two "Whole Property — Painting Supplies" lines (two inspection batches
 *     each emitted one with slightly different materials, so the dedup key
 *     — which includes material names — let both through);
 *   • a "Whole Property — Review damaged findings" placeholder that
 *     duplicated the fire-extinguisher line (the inspection's "Compliance"
 *     pseudo-room was quoted as "Whole Property — …", so the damaged-room
 *     safety net thought the room was missing);
 *   • a 0.5h travel line on a ~13-day job (the prompt says 0.5h per day on
 *     site plus a setup/cleanup line on multi-day jobs);
 *   • landfill fees on three trash-out lines AND a separate dump-run line;
 *   • 14 gallons of primer (a gallon on every repaint line) and a kitchen
 *     repaint line with no paint on it;
 *   • no line at all for a missing range hood (inspection: P);
 *   • a water-damaged vanity "fixed" with a tube of caulk;
 *   • no note that the inspector recommended asbestos / lead paint testing.
 *
 * Everything here is pure (no Supabase, no fetch) so it can be unit tested
 * and run on any parse path. Fixes that are safe to make automatically
 * (merge duplicate supplies lines, scale travel, add $0 note lines) change
 * the quote; anything that needs judgment becomes an owner-facing note.
 */
import type { Room, RoomItem } from "./types";

/** The inspection shape these checks read — structurally compatible with
 *  both InspectionRoom (types.ts) and aiParseInspection's InspectionInput
 *  rooms, where sqft is optional and notes may be blank. */
export interface ReviewInspectionRoom {
  name: string;
  sqft?: number;
  items: { name: string; condition: string; notes?: string | null }[];
}
import { isSuppliesOnlyLine } from "./line-canon";

const matTotal = (it: RoomItem): number =>
  (it.materials || []).reduce((s, m) => s + (Number(m.c) || 0), 0);

const lineText = (it: RoomItem): string =>
  `${it.detail} ${it.comment || ""} ${(it.materials || []).map((m) => m.n).join(" ")}`.toLowerCase();

const normSpace = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

/** "Kitchen — Repaint walls" → "kitchen". */
export function detailLocation(detail: string): string {
  return normSpace(String(detail || "").split(/\s+[—\-:]\s*/)[0] || "");
}

const tiersKey = (it: RoomItem): string =>
  Array.isArray(it.tiers) ? [...it.tiers].sort().join(",") : String(it.tier || "");

const newId = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(16).slice(2) + "00000000"
  ).slice(0, 8);

/* ------------------------------------------------------------------ */
/* 1. Supplies lines: one per kind per job                             */
/* ------------------------------------------------------------------ */

/**
 * Collapse supplies-only lines that share the same detail (and tier set) into
 * the one with the larger material total. validateQuote's dedup keys on
 * detail + material names, so two batches that each wrote "Whole Property —
 * Painting Supplies" with slightly different materials ($40 vs $40 + $10
 * spackle) both survived. The prompt already says supplies go ONCE per job.
 */
export function consolidateSuppliesLines(rooms: Room[]): { rooms: Room[]; removed: string[] } {
  const keep = new Map<string, RoomItem>();
  rooms.forEach((r) => r.items.forEach((it) => {
    if (!isSuppliesOnlyLine(it.detail)) return;
    const key = `${normSpace(it.detail)}|${tiersKey(it)}`;
    const cur = keep.get(key);
    if (!cur || matTotal(it) > matTotal(cur)) keep.set(key, it);
  }));
  const removed: string[] = [];
  const out = rooms
    .map((r) => ({
      ...r,
      items: r.items.filter((it) => {
        if (!isSuppliesOnlyLine(it.detail)) return true;
        const key = `${normSpace(it.detail)}|${tiersKey(it)}`;
        if (keep.get(key) === it) return true;
        removed.push(it.detail);
        return false;
      }),
    }))
    .filter((r) => r.items.length > 0);
  return { rooms: out, removed };
}

/* ------------------------------------------------------------------ */
/* 2. Damaged-room safety net: pseudo-rooms quoted as Whole Property    */
/* ------------------------------------------------------------------ */

/** Inspection "rooms" that are really checklists, not places. The AI quotes
 *  their findings as "Whole Property — …" lines. */
export const PSEUDO_ROOM = /^(compliance|safety|general|whole (house|property)|utilities|systems|mechanicals?)$/i;

const STOP_WORDS = new Set(["with", "from", "that", "this", "area", "room", "other", "item", "items", "condition"]);

/** Content words of an inspection finding name, crudely stemmed:
 *  "Range Hood/Microwave" → ["range", "hood", "microwave"]. */
export function findingWords(name: string): string[] {
  return String(name || "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

/** True when some quote line names the finding (any content word, as a
 *  whole word: "fire" must not match "fireplace"). */
export function findingCovered(findingName: string, lines: RoomItem[]): boolean {
  const words = findingWords(findingName);
  if (!words.length) return true; // nothing to match on — don't flag
  return lines.some((it) => {
    const lw = new Set(findingWords(lineText(it)));
    return words.some((w) => lw.has(w));
  });
}

/**
 * A damaged inspection room the quote seems to have skipped is really
 * covered when it's a pseudo-room ("Compliance") and every one of its D/P
 * findings is named on some quote line (the AI wrote "Whole Property —
 * Install fire extinguisher"). Real rooms keep the original prefix match.
 */
export function pseudoRoomCovered(room: ReviewInspectionRoom, rooms: Room[]): boolean {
  if (!PSEUDO_ROOM.test(String(room.name || "").trim())) return false;
  const lines = rooms.flatMap((r) => r.items);
  const damaged = (room.items || []).filter((f) => f.condition === "D" || f.condition === "P");
  return damaged.every((f) => findingCovered(f.name, lines));
}

/* ------------------------------------------------------------------ */
/* 3. Multi-day travel and setup                                        */
/* ------------------------------------------------------------------ */

/** "Whole Property — Travel…", "Whole Property - Travel…" (either dash), a
 *  line that starts "Travel", or "…travel, prep…". */
const TRAVEL_LINE = /(?:^|[—–-]\s*)travel\b|travel,\s*prep/i;
const SETUP_LINE = /setup|set-up|daily clean.?up|final walk/i;

/** Days on site: the larger of the AI's estimate and labor ÷ (crew × 8h). */
export function daysOnSite(rooms: Room[], estDays?: number | null, crewSize?: number | null): number {
  const hrs = rooms.reduce(
    (s, r) => s + r.items.reduce((a, it) => a + (TRAVEL_LINE.test(it.detail) ? 0 : Number(it.laborHrs) || 0), 0),
    0,
  );
  const crew = crewSize && crewSize > 0 ? crewSize : 2;
  return Math.max(Number(estDays) || 0, Math.ceil(hrs / (crew * 8)));
}

/**
 * The owner's rule (prompt "TRAVEL / SETUP / CLEANUP"): on multi-day jobs,
 * travel is 0.5h per day on site, plus one "Setup, daily cleanup and final
 * walk" line of about 3-4h. The model keeps writing the single-day 0.5h
 * line. Only RAISES an existing travel line (never lowers it); a missing
 * setup line on a 3+ day job becomes an owner note.
 */
export function applyMultiDayTravel(
  rooms: Room[],
  estDays?: number | null,
  crewSize?: number | null,
): { rooms: Room[]; notes: string[] } {
  const days = daysOnSite(rooms, estDays, crewSize);
  const notes: string[] = [];
  if (days < 2) return { rooms, notes };
  const want = Math.round(days * 0.5 * 10) / 10;
  const all = rooms.flatMap((r) => r.items);
  const travel = all.find((it) => TRAVEL_LINE.test(it.detail));
  const hasSetup = all.some((it) => SETUP_LINE.test(it.detail));
  let out = rooms;
  if (travel && (Number(travel.laborHrs) || 0) < want) {
    const t = travel;
    const before = Number(t.laborHrs) || 0;
    out = out.map((r) => ({
      ...r,
      items: r.items.map((it) => it === t
        ? { ...it, laborHrs: want, detail: `Whole Property — Travel: about ${days} days on site at 0.5 hr a day` }
        : it),
    }));
    notes.push(`Travel raised from ${before}h to ${want}h: about ${days} days on site at 0.5 hr a day.`);
  }
  // The setup line is a NOTE, not an auto-add: when the completed-job labor
  // calibration is active, aiParsePdfSingle deliberately drops the generic
  // "Job setup, staging & cleanup" overhead line (the team's actual hours
  // already include it), so adding hours back here could double-count.
  if (days >= 3 && !hasSetup) {
    notes.push(`No "Setup, daily cleanup and final walk" line on a ${days}-day job. Your multi-day rule adds one of about 3-4h.`);
  }
  return { rooms: out, notes };
}

/* ------------------------------------------------------------------ */
/* 4. Hazard testing note ($0 line)                                     */
/* ------------------------------------------------------------------ */

const HAZARD = /asbestos|lead[- ](?:based )?paint|lead (?:test|testing)/i;

/**
 * When the inspection or the quote's own comments mention asbestos or lead
 * paint, the quote must say testing is not included — a $0 note line, the
 * owner's convention for optional items. Added only if no line already
 * mentions testing.
 */
export function ensureHazardTestingNote(rooms: Room[], inspectionRooms?: ReviewInspectionRoom[] | null): { rooms: Room[]; added: boolean } {
  const inspText = (inspectionRooms || [])
    .flatMap((r) => (r.items || []).map((f) => `${f.name} ${f.notes || ""}`))
    .join(" ");
  const quoteText = rooms.flatMap((r) => r.items.map((it) => it.comment || "")).join(" ");
  if (!HAZARD.test(inspText) && !HAZARD.test(quoteText)) return { rooms, added: false };
  const already = rooms.some((r) => r.items.some((it) => /test/i.test(it.detail) && /asbestos|lead/i.test(it.detail)));
  if (already) return { rooms, added: false };
  const note: RoomItem = {
    id: newId(),
    detail: "Whole Property — Note: asbestos and lead paint testing not included",
    condition: "-",
    comment: "The inspection points to possible asbestos or lead paint. Testing is not included in this quote; it can be arranged before any sanding or demolition.",
    laborHrs: 0,
    materials: [{ n: "Materials", c: 0 }],
  };
  const general = rooms.find((r) => r.name === "General");
  const out = general
    ? rooms.map((r) => (r === general ? { ...r, items: [...r.items, note] } : r))
    : [...rooms, { name: "General", items: [note] }];
  return { rooms: out, added: true };
}

/* ------------------------------------------------------------------ */
/* 5. Owner-facing review notes (judgment calls, never auto-changed)    */
/* ------------------------------------------------------------------ */

type PaintKind = "wall" | "ceiling" | "trim" | "primer";

function paintKind(name: string): PaintKind | null {
  const n = name.toLowerCase();
  if (!/paint|primer|semi.?gloss|enamel/.test(n)) return null;
  if (/stain|poly|spray|aerosol|touch.?up pen/.test(n)) return null;
  if (/primer/.test(n)) return "primer";
  if (/ceiling/.test(n)) return "ceiling";
  if (/trim|semi.?gloss|baseboard|enamel|door/.test(n)) return "trim";
  return "wall";
}

/** Gallons on a paint material: "(3 gal)" in the name, else qty, else 1. */
export function gallonsOf(m: { n: string; qty?: number }): number {
  const g = /(\d+(?:\.\d+)?)\s*(?:gal|gallon)/i.exec(m.n);
  if (g) return Number(g[1]);
  const q = Number(m.qty);
  return q > 0 ? q : 1;
}

export function paintGallons(rooms: Room[]): Record<PaintKind, number> {
  const out: Record<PaintKind, number> = { wall: 0, ceiling: 0, trim: 0, primer: 0 };
  rooms.forEach((r) => r.items.forEach((it) => (it.materials || []).forEach((m) => {
    if (!(Number(m.c) > 0)) return;
    const k = paintKind(m.n);
    if (k) out[k] += gallonsOf(m);
  })));
  return out;
}

const REPAINT = /\b(re-?paint|full paint|paint (?:the )?(?:walls|room|ceiling)|paint and patch)\b/i;
const FEE = /landfill|dump fee|dump\b|disposal fee|tipping/i;
const DUMP_RUN_LINE = /dump run|haul(?:ing)? (?:debris )?to (?:the )?landfill/i;
const WATER_DAMAGE = /water[- ]damage/i;
const SEAL_ONLY = /caulk|sealant|silicone|aerator|putty/i;

export function quoteReviewNotes(rooms: Room[], inspectionRooms?: ReviewInspectionRoom[] | null): string[] {
  const notes: string[] = [];
  const lines = rooms.flatMap((r) => r.items);

  // a. Landfill fees counted more than once.
  const feeLines = lines.filter((it) => (it.materials || []).some((m) => Number(m.c) > 0 && FEE.test(m.n)));
  const dumpRuns = lines.filter((it) => DUMP_RUN_LINE.test(it.detail));
  if (dumpRuns.length && feeLines.some((it) => !dumpRuns.includes(it))) {
    notes.push(`Dump fees may be counted twice: "${dumpRuns[0].detail}" plus landfill fees on ${feeLines.filter((it) => !dumpRuns.includes(it)).length} other line(s). One truckload usually carries several rooms.`);
  } else if (feeLines.length >= 3) {
    notes.push(`${feeLines.length} lines each charge a landfill or dump fee. Check that loads aren't counted once per room.`);
  }

  // b. Paint quantities.
  const gal = paintGallons(rooms);
  if (gal.primer >= 4 && gal.primer > gal.wall * 0.5) {
    notes.push(`Primer looks high: ${gal.primer} gal against ${gal.wall} gal of wall paint. Spot priming patched areas usually shares about 1 gal across 3 rooms.`);
  }
  if (gal.ceiling > 4) notes.push(`Ceiling paint looks high: ${gal.ceiling} gal. Ceilings usually share 2-4 gal for the whole house.`);
  if (gal.trim > 3) notes.push(`Trim paint looks high: ${gal.trim} gal. One gallon of semi-gloss usually covers several rooms of trim.`);
  const sqftByRoom = new Map<string, number>();
  (inspectionRooms || []).forEach((r) => { if ((r.sqft || 0) > 0) sqftByRoom.set(normSpace(r.name), r.sqft as number); });
  lines.forEach((it) => {
    const sqft = sqftByRoom.get(detailLocation(it.detail));
    if (!sqft) return;
    const wall = (it.materials || []).filter((m) => Number(m.c) > 0 && paintKind(m.n) === "wall").reduce((s, m) => s + gallonsOf(m), 0);
    const cap = Math.max(1, Math.ceil(sqft / 60));
    if (wall > cap) notes.push(`${it.detail}: ${wall} gal of wall paint for about ${sqft} sqft of floor. About ${cap} gal is usual.`);
  });

  // c. A repaint line with no paint on it (and not saying it shares paint).
  lines.forEach((it) => {
    // Detail only: a Carpentry patch line whose comment says "then repaint"
    // legitimately leaves the paint to its Painting partner (rule 5a).
    if (!REPAINT.test(it.detail)) return;
    if (isSuppliesOnlyLine(it.detail)) return;
    const hasPaint = (it.materials || []).some((m) => Number(m.c) > 0 && paintKind(m.n) && paintKind(m.n) !== "primer");
    const shares = /\b(shared|uses the|from the|covered (?:by|on|under))\b/i.test(it.comment || "");
    if (!hasPaint && !shares && matTotal(it) > 0) {
      notes.push(`${it.detail}: repaint line with no paint on it. Add the wall paint or say which line's paint it shares.`);
    }
  });

  // d. Water damage resolved with caulk only.
  lines.forEach((it) => {
    if (!WATER_DAMAGE.test(it.comment || "") && !WATER_DAMAGE.test(it.detail)) return;
    if (/repair|replace|rebuild|cut out/i.test(it.detail)) return;
    const mats = (it.materials || []).filter((m) => Number(m.c) > 0);
    if (!mats.length || !mats.every((m) => SEAL_ONLY.test(m.n))) return;
    const loc = detailLocation(it.detail);
    const repairedElsewhere = lines.some((o) => o !== it && detailLocation(o.detail) === loc && /repair|replace/i.test(o.detail) && WATER_DAMAGE.test(`${o.detail} ${o.comment || ""}`));
    if (!repairedElsewhere) notes.push(`${it.detail}: mentions water damage but only caulk or sealant is quoted. Add a repair line or confirm caulk is enough.`);
  });

  // e. Inspection findings marked P or D that no line in that room names.
  const missed: string[] = [];
  (inspectionRooms || []).forEach((room) => {
    const loc = normSpace(room.name);
    const pseudo = PSEUDO_ROOM.test(room.name.trim());
    const roomLines = lines.filter((it) => {
      const l = detailLocation(it.detail);
      return pseudo ? true : l === loc || l === "whole property";
    });
    (room.items || []).forEach((f) => {
      if (f.condition !== "P" && f.condition !== "D") return;
      if (/clean/i.test(f.name)) return; // whole-property cleaning lines cover these
      if (!findingCovered(f.name, roomLines)) missed.push(`${room.name}: ${f.name} (${f.condition})`);
    });
  });
  if (missed.length) {
    const shown = missed.slice(0, 8).join("; ");
    notes.push(`Inspection findings with no matching line: ${shown}${missed.length > 8 ? `; and ${missed.length - 8} more` : ""}. Add a line or a $0 note for each.`);
  }

  return notes;
}
