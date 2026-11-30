/**
 * Grizz's cautions — the safety points raised by the work on a quote.
 *
 * Replaces the old per-line scope checklist on the quote screen (2026-11-30).
 * That checklist matched every line against door templates, so a door-sweep
 * line got "Haul away and dispose of old entry door", and every matching line
 * asked "Was the home built before 1978?" again. Bernard's ask: a simple
 * cautions section, only the safety issues the quoted work raises, each once.
 *
 * How it works:
 * - Each caution is triggered by what a line DOES (cut out, scrape, rewire,
 *   dig...), not by what category it's in.
 * - Each caution shows ONCE for the whole quote, with the areas that raised it.
 * - $0 option / note lines don't raise cautions (they aren't the work).
 * - Job-level facts (built before 1978) are asked at the start of the job, with
 *   the other quote questions (quote-questions.ts), and saved on the quote as
 *   `jobFacts`. The card only asks if the start never did.
 *
 * PURE: no imports beyond types, so it runs in tests and on the server.
 */

export type YesNo = "yes" | "no";

/** Job-level facts, saved on the quote blob as `jobFacts`. */
export interface JobFacts {
  /** Was the building built before 1978? Absent = not answered yet. */
  builtBefore1978?: YesNo;
  /** Cautions the owner tapped OK on (hidden after that). */
  cautionsOk?: string[];
}

export function readJobFacts(v: unknown, legacy?: { pre1978?: unknown }): JobFacts {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const out: JobFacts = {};
  if (o.builtBefore1978 === "yes" || o.builtBefore1978 === "no") out.builtBefore1978 = o.builtBefore1978;
  // AppFolio imports flag pre-1978 properties as `pre1978: true` on the job.
  // `false` there only means "not flagged", so it never answers "no".
  else if (legacy?.pre1978 === true) out.builtBefore1978 = "yes";
  if (Array.isArray(o.cautionsOk)) {
    const ok = o.cautionsOk.filter((x): x is string => typeof x === "string" && x.length <= 40);
    if (ok.length) out.cautionsOk = Array.from(new Set(ok)).slice(0, 30);
  }
  return out;
}

export interface CautionDef {
  id: string;
  title: string;
  text: string;
  /** Only applies to a building from before this year: 1978 for lead paint,
   *  1981 for asbestos (OSHA presumes it in materials installed before 1981). */
  oldBuilding?: 1978 | 1981;
  test: (line: string) => boolean;
}

/** "Repair/replace the closet door" is a repair, not a replacement. */
function norm(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(repair|fix|adjust)\s*(?:\/|\bor\b|\band\/or\b|&)\s*(?:if needed\s+)?replace\b/g, "$1")
    .replace(/\s+/g, " ");
}

const DISTURB = String.raw`(?:scrap(?:e|es|ed|ing)|sand(?:ing)?|strip(?:s|ped|ping)?|demo(?:lish|lition)?|tear(?:ing)?\s*(?:out|off|down)|tear-out|cut(?:ting)?\s+(?:out|open|into)|cut-out|remov(?:e|es|ed|ing)|rip(?:ping)?\s+out|pull(?:ing)?\s+(?:out|off))`;
// Painted surfaces. Not plain "base" (commercial base is usually vinyl) and not
// "window" (taking down a window shade isn't disturbing paint).
const PAINTED = String.raw`(?:paint|casing|trim|baseboards?|wood base|base trim|base shoe|quarter round|drywall|plaster|walls?|ceiling|window sash|window trim|cabinets?|siding|paneling|wallpaper|jambs?|door frames?|railings?|porch|fascia|soffits?|rotted (?:wood|board|trim))`;

// Lead paint: work that scrapes, sands, cuts or tears out painted surfaces, or
// replaces windows. Small patching and touch-up doesn't trigger it.
const LEAD_RE = new RegExp(
  String.raw`\b${DISTURB}\b[^.;]{0,60}\b${PAINTED}\b|\b${PAINTED}\b[^.;]{0,30}\b${DISTURB}\b|\breplac(?:e|ing)\s+(?:the\s+|all\s+|\d+\s+)?(?:old\s+)?windows?\b|\bnew\s+windows?\b`,
);
// Asbestos: cutting / tearing out ceilings, drywall, texture, vinyl or floor tile.
const ASBESTOS_RE = new RegExp(
  String.raw`\b(?:popcorn|acoustic(?:al)?\s+ceiling|cottage cheese)\b|\b${DISTURB}\b[^.;]{0,60}\b(?:drywall|ceiling|plaster|texture|sheet vinyl|vinyl|linoleum|floor tile|tile floor|vinyl tile|mastic|pipe insulation|duct wrap)\b`,
);
const ELECTRICAL_RE = /\b(?:outlets?|receptacles?|switch(?:es)?|gfci|gfi|afci|wiring|rewir\w*|hard-?wired?|circuits?|breakers?|j-?box(?:es)?|junction box(?:es)?|light fixtures?|ceiling fans?|ballasts?|electrical|(?:open|electrical|outlet|device|switch|weatherproof)\s+(?:box|cover)(?:es)?)\b/;
const GAS_RE = /\bgas\b(?!\s+station)|\bpilot light\b/;
const HEIGHT_RE = /\b(?:roof(?:ing)?|gutters?|second[- ]stor(?:y|ies)|2nd[- ]stor(?:y|ies)|two[- ]stor(?:y|ies)|scaffold\w*|chimney|fascia|soffits?|extension ladder)\b/;
const MOLD_RE = /\b(?:mold|mildew)\b|\b(?:water[- ]damag\w*|leak\w*|flood\w*)\b[^.;]{0,80}\b(?:cut|remov\w*|tear|drywall|ceiling|subfloor|patch)\b|\b(?:cut|remov\w*|tear|drywall|ceiling|subfloor|patch)\b[^.;]{0,80}\b(?:water[- ]damag\w*|leak\w*|flood\w*)\b/;
const SILICA_RE = /\b(?:cut(?:s|ting)?|grind(?:s|ing)?|drill(?:s|ing)?|demo\w*|tear(?:ing)?\s*out|tear-out|saw(?:s|ing)?|chip(?:s|ping)?|break(?:ing)?\s+up|jackhammer\w*)\b[^.;]{0,40}\b(?:concrete|masonry|brick|block|mortar|stone|tile|cement board|grout|countertop)\b|\b(?:tile saw|core drill\w*|tuckpoint\w*|grout removal)\b/;
const DIG_RE = /\b(?:dig(?:ging)?|post holes?|fence posts?|trench\w*|auger|footings?|bur(?:y|ied)\s+(?:line|cable|wire|pipe)\w*)\b/;
const WALL_RE = /\bload[- ]bearing\b|\bheaders?\b|\b(?:remov\w*|knock\w*\s+(?:out|down)|open(?:ing)?\s+up|tear\w*\s+out|demo\w*)\s+(?:a\s+|the\s+|part of (?:a |the )?|section of (?:a |the )?)?(?:\w+\s+)?wall\b/;

export const CAUTIONS: CautionDef[] = [
  {
    id: "lead",
    title: "Lead paint",
    text: "Scraping, sanding, cutting or tearing out painted surfaces can release lead dust. In homes and child-occupied spaces, EPA RRP rules apply: certified firm, lead-safe setup and cleanup.",
    oldBuilding: 1978,
    test: (l) => LEAD_RE.test(l),
  },
  {
    id: "asbestos",
    title: "Asbestos",
    text: "Textured ceilings, drywall mud, vinyl flooring, floor tile and its glue can contain asbestos in older buildings. Test before you cut or tear it out.",
    oldBuilding: 1981,
    test: (l) => ASBESTOS_RE.test(l),
  },
  {
    id: "electrical",
    title: "Electrical",
    text: "Shut off the breaker and check with a tester that the circuit is dead before touching any wires.",
    test: (l) => ELECTRICAL_RE.test(l),
  },
  {
    id: "gas",
    title: "Gas",
    text: "Shut off gas at the appliance valve, leak-test every joint with soapy water, and check the vent before you leave.",
    test: (l) => GAS_RE.test(l),
  },
  {
    id: "height",
    title: "Working at height",
    text: "Set the ladder on firm, level ground at a 4-to-1 angle, keep three points of contact, and use fall protection on a roof.",
    test: (l) => HEIGHT_RE.test(l),
  },
  {
    id: "mold",
    title: "Water damage and mold",
    text: "Check the cut-out for mold, wear an N95 or better, bag the debris, and make sure the leak is fixed before you close it up.",
    test: (l) => MOLD_RE.test(l),
  },
  {
    id: "silica",
    title: "Silica dust",
    text: "Cutting or grinding concrete, tile, stone or masonry makes silica dust. Wet-cut or use a vacuum shroud, and wear a respirator.",
    test: (l) => SILICA_RE.test(l),
  },
  {
    id: "dig",
    title: "Digging",
    text: "Call 811 before you dig so buried gas, power and water lines get marked first.",
    test: (l) => DIG_RE.test(l),
  },
  {
    id: "wall",
    title: "Cutting into a wall",
    text: "Check whether the wall is load-bearing before you cut. A load-bearing wall needs a header and may need a permit.",
    test: (l) => WALL_RE.test(l),
  },
];

/** "Bedroom 2 — Replace door" → "Bedroom 2". */
function areaOf(detail: string): string {
  const i = detail.indexOf(" — ");
  return i > 0 ? detail.slice(0, i).trim() : "";
}

/** $0 option / note lines describe choices, not the work being quoted. */
export function isOptionLine(roomName: string, detail: string): boolean {
  if (/\b(?:options?|notes?)\b/i.test(roomName)) return true;
  const area = areaOf(detail);
  const task = (area ? detail.slice(detail.indexOf(" — ") + 3) : detail).trim();
  return /^option\b/i.test(task);
}

export interface JobCaution {
  id: string;
  title: string;
  text: string;
  /** Set when it depends on the build year and the answer doesn't settle it:
   *  show "(if built before {year})". The question only asks about 1978, so
   *  asbestos keeps "(if built before 1981)" after a "1978 or newer" answer. */
  ifBuiltBefore?: 1978 | 1981;
  /** Where on the quote it comes from (areas, else rooms), each once. */
  from: string[];
}

export interface CautionsView {
  cautions: JobCaution[];
  /** Ask "Built before 1978?" on the card: an old-building caution is raised
   *  and the start of the job never answered it. */
  askBuildYear: boolean;
}

type LineLike = { detail?: string; comment?: string };
type RoomLike = { name: string; items: LineLike[] };

/** Every caution the quote raises, each once. */
export function jobCautions(rooms: RoomLike[], facts: JobFacts = {}): CautionsView {
  const hits = new Map<string, string[]>();
  for (const r of rooms) {
    for (const it of r.items || []) {
      const detail = it.detail || it.comment || "";
      if (!detail.trim() || isOptionLine(r.name || "", detail)) continue;
      const line = norm(detail);
      const where = areaOf(detail) || r.name || "";
      for (const c of CAUTIONS) {
        if (!c.test(line)) continue;
        const list = hits.get(c.id) ?? [];
        if (where && !list.includes(where)) list.push(where);
        hits.set(c.id, list);
      }
    }
  }
  const ok = new Set(facts.cautionsOk ?? []);
  const old = facts.builtBefore1978;
  const cautions: JobCaution[] = [];
  let askBuildYear = false;
  for (const c of CAUTIONS) {
    const from = hits.get(c.id);
    if (!from) continue;
    const cutoff = c.oldBuilding;
    // "No, 1978 or newer" rules out only what stopped before 1978.
    if (cutoff === 1978 && old === "no") continue;
    if (cutoff && old === undefined) askBuildYear = true;
    if (ok.has(c.id)) continue;
    const ifBuiltBefore = cutoff && old !== "yes" ? cutoff : undefined;
    cautions.push({ id: c.id, title: c.title, text: c.text, ...(ifBuiltBefore ? { ifBuiltBefore } : {}), from });
  }
  return { cautions, askBuildYear };
}

/* ── The start-of-job question ── */

export const BUILD_YEAR_QUESTION_ID = "built_1978";
export const BUILD_YEAR_OPTIONS = ["Yes", "No", "Not sure"] as const;

/** Does the job description touch anything an old building makes risky
 *  (paint, drywall, ceilings, flooring, trim, windows, demo)? Then the start of
 *  the job asks the build year. Broad on purpose: one tap at the start beats a
 *  missed lead caution. */
export function descriptionNeedsBuildYear(description: string): boolean {
  const d = norm(description);
  if (!d.trim()) return false;
  return /\b(?:paint\w*|primer|drywall|sheetrock|plaster|ceilings?|texture|popcorn|wallpaper|trim|casing|base(?:board)?|windows?|doors?|jambs?|siding|cabinets?|vinyl|linoleum|tile|flooring|floor|carpet|demo\w*|tear\w*\s*out|scrap\w*|sand(?:ing)?|strip\w*|remodel\w*|renovat\w*|wall)\b/.test(d);
}

/** Read the tapped / typed answer to the build-year question. */
export function readBuildYearAnswer(answer: string | undefined): YesNo | undefined {
  const a = (answer || "").trim().toLowerCase();
  if (/^(?:yes|y)\b/.test(a) || /\bbefore 1978\b/.test(a)) return "yes";
  if (/^(?:no|n)\b/.test(a) || /\b(?:after|since) 1978\b/.test(a)) return "no";
  return undefined;
}
