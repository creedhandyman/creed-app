// Clarifying questions before pricing (2026-11-26).
//
// After the job description + photos are in, the AI reads them and asks 3-5
// questions about the unknowns that would move the price: sizes / quantities,
// who supplies materials, access / height, haul-away, occupied or vacant,
// finish level. Each question carries tap answers and the assumption the quote
// will make if it is skipped.
//
// Pure: the prompt, the reply reader and the answer merge. The app's call is
// quote-questions-client.ts; the agent API's draft_quote calls it server-side.
// Answers are appended to the description the pricing AI reads; skipped
// questions become `assumptions` saved on the quote (blob.assumptions) and
// printed on the PDF / quote page.

export const QUESTION_TOPICS = ["size", "materials", "access", "haul_away", "occupancy", "finish", "other"] as const;
export type QuestionTopic = (typeof QUESTION_TOPICS)[number];

export interface QuoteQuestion {
  id: string;
  question: string;
  topic: QuestionTopic;
  /** Tap answers (0-5). Empty = free text only. */
  options: string[];
  /** What the quote assumes when the question is skipped — customer-readable. */
  assume: string;
}

export interface QuestionAnswer {
  id: string;
  /** The tapped option and/or typed text. Blank = not answered. */
  answer?: string;
  skipped?: boolean;
}

export const MIN_QUESTIONS = 3;
export const MAX_QUESTIONS = 5;
const MAX_OPTIONS = 5;

export const QUESTIONS_SYSTEM_PROMPT = `You help a handyman price a job. Before the price is built, read the job description and photos and ask the few questions whose answers would CHANGE THE PRICE.

Ask about real unknowns only, in this order of importance:
- size / quantity (square feet, linear feet, how many doors / outlets / fixtures, wall height)
- materials (who supplies them: us or the customer; a specific product already picked)
- access / height (ladder, two-story, attic or crawlspace, tight space)
- haul-away (old fixtures, debris, appliances: do we remove and dispose)
- occupancy (occupied with furniture to move, or vacant)
- finish level (builder grade vs. high end; paint sheen; match existing)
- for a new or replacement door, cabinet or trim: whether the existing doors and trim are stained wood or painted (the finish work differs)

Ask the question with the BIGGEST price swing first. The ones that have moved this business's real quotes the most:
- SCOPE BOUNDARY: where the job stops. "Shower walls only, or the floor / pan too?", "Walls only, or ceilings and trim too?", "Just the damaged board, or the whole run?", "Repair it, or replace it?" A boundary question beats a detail question.
- HOW MUCH, IN RANGES THAT CHANGE HOURS: tap options that are counts or sizes, e.g. "1-2 spots" / "3-5 spots" / "A whole wall", "Up to 2 ft" / "2-4 ft" / "Bigger" — not yes/no.
- SAME OPENING: for a door or window, is the new one the same size as the old (drop-in) or does the opening change (framing, trim, drywall)?
- MATCHING: texture to match on a drywall patch (smooth / orange peel / knockdown), color change vs. same color on paint (a color change adds a coat).
- HAUL-AWAY SIZE: a few bags that leave with the truck, or a full load to the dump (and how many loads).
Don't spend a question on something the price barely depends on (paint brand, exact hardware finish) when a scope question is still open.

Rules:
- Ask ${MIN_QUESTIONS} to ${MAX_QUESTIONS} questions. Fewer (even 0) ONLY when the description and photos already answer the rest — never pad with questions that would not change the price.
- Never ask something the description or photos already answer. Never ask about scheduling, contact details, budget or payment.
- Never ask what year the building was built or whether it is pre-1978: the app asks that itself.
- Short plain words a handyman reads at a glance on a phone (under 90 characters).
- 2 to 5 tap answers per question when the answer is a pick (e.g. "Us", "Customer"); none when it is a number or measurement the handyman types.
- "assume": what the quote will assume if the question is skipped, written for the CUSTOMER to read on the quote (e.g. "Customer supplies the vanity; quote is labor and install parts only."). Pick the most likely, typical case, and state the scope plainly enough that a different answer clearly means a change order (e.g. "Shower walls only; the floor and pan stay as they are.").

Reply with ONLY this JSON, no prose:
{"questions":[{"id":"q1","topic":"size|materials|access|haul_away|occupancy|finish|other","question":"...","options":["..."],"assume":"..."}]}`;

/** The user turn: the description (photos ride as image blocks next to it). */
export function questionsUserText(description: string, photoCount: number): string {
  const d = description.trim();
  return (
    (d ? `JOB DESCRIPTION:\n${d}\n\n` : "JOB DESCRIPTION: (none — photos only)\n\n") +
    (photoCount > 0 ? `${photoCount} photo${photoCount === 1 ? "" : "s"} of the job attached.\n\n` : "No photos.\n\n") +
    "Ask your questions now."
  );
}

/** The whole Anthropic request body (the app sends it through /api/ai, the
 *  server through callClaude). Images: https URLs or data URIs. */
export function questionsRequestBody(description: string, images: string[]): Record<string, unknown> {
  const content: Array<Record<string, unknown>> = [];
  for (const img of images.slice(0, 10)) {
    if (/^https?:\/\//.test(img)) content.push({ type: "image", source: { type: "url", url: img } });
    else {
      const m = img.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
      if (m) content.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
    }
  }
  content.push({ type: "text", text: questionsUserText(description, content.length) });
  return {
    model: "claude-sonnet-5-5",
    // Quick read, not deep reasoning: no thinking (Sonnet 5.5's off switch).
    thinking: { type: "between_tools" },
    max_tokens: 1500,
    system: QUESTIONS_SYSTEM_PROMPT,
    messages: [{ role: "user", content }],
  };
}

const clip = (v: unknown, n: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "";

/** Read the AI's reply. Never throws; [] on anything unreadable. Caps at
 *  MAX_QUESTIONS, drops questions with no text, dedupes options + questions,
 *  gives every question a unique id. */
export function parseQuestions(raw: string): QuoteQuestion[] {
  if (!raw) return [];
  let parsed: unknown;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { return []; }
  const list = (parsed as { questions?: unknown })?.questions;
  if (!Array.isArray(list)) return [];
  const out: QuoteQuestion[] = [];
  const seenQ = new Set<string>();
  const seenId = new Set<string>();
  for (const q of list) {
    if (!q || typeof q !== "object") continue;
    const r = q as Record<string, unknown>;
    const question = clip(r.question, 160);
    if (!question) continue;
    const key = question.toLowerCase();
    if (seenQ.has(key)) continue;
    seenQ.add(key);
    const topic = (QUESTION_TOPICS as readonly string[]).includes(r.topic as string) ? (r.topic as QuestionTopic) : "other";
    const opts: string[] = [];
    if (Array.isArray(r.options)) {
      for (const o of r.options) {
        const s = clip(o, 60);
        if (s && !opts.some((x) => x.toLowerCase() === s.toLowerCase())) opts.push(s);
        if (opts.length >= MAX_OPTIONS) break;
      }
    }
    let id = clip(r.id, 20).replace(/[^a-z0-9_-]/gi, "") || `q${out.length + 1}`;
    while (seenId.has(id)) id = `${id}_${out.length + 1}`;
    seenId.add(id);
    out.push({ id, question, topic, options: opts, assume: clip(r.assume, 220) });
    if (out.length >= MAX_QUESTIONS) break;
  }
  return out;
}

/** Validate questions coming back from storage or a client (same rules). */
export function readQuestions(v: unknown): QuoteQuestion[] {
  if (!Array.isArray(v)) return [];
  return parseQuestions(JSON.stringify({ questions: v }));
}

/** The assumption line for a skipped question: its own `assume`, else the
 *  question turned into a plain "not confirmed" note. */
export function assumptionFor(q: QuoteQuestion): string {
  return q.assume || `Not confirmed: ${q.question.replace(/\?+$/, "")}.`;
}

/** Heads the answers added to the job description (price on these). */
export const ANSWERS_HEADER = "Quote questions answered (price on these):";

export interface AppliedAnswers {
  /** The job description with the answers added (no assumptions) — what the
   *  description box shows afterwards, so a rebuild keeps the answers. */
  description: string;
  /** The description for the pricing AI: the original + answers + assumptions. */
  text: string;
  /** Customer-readable assumptions (skipped / unanswered questions). */
  assumptions: string[];
  answered: { question: string; answer: string }[];
}

/** Merge the answers into the description. A question with no answer (blank,
 *  skipped, or missing from `answers`) is an assumption. */
export function applyAnswers(description: string, questions: QuoteQuestion[], answers: QuestionAnswer[]): AppliedAnswers {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const answered: AppliedAnswers["answered"] = [];
  const assumptions: string[] = [];
  for (const q of questions) {
    const a = byId.get(q.id);
    const ans = a && !a.skipped ? clip(a.answer, 300) : "";
    if (ans) answered.push({ question: q.question, answer: ans });
    else assumptions.push(assumptionFor(q));
  }
  let text = description.trim();
  if (answered.length) {
    text += (text ? "\n\n" : "") + `${ANSWERS_HEADER}\n` +
      answered.map((x) => `- ${x.question} → ${x.answer}`).join("\n");
  }
  const withAnswers = text;
  if (assumptions.length) {
    text += `\n\nASSUMPTIONS (not confirmed — price the job on these and do not add lines for the other case):\n` +
      assumptions.map((x) => `- ${x}`).join("\n");
  }
  return { description: withAnswers, text, assumptions, answered };
}

/** The quote's saved assumptions (blob.assumptions). Never throws. */
export function readAssumptions(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const s of v) {
    const c = clip(s, 300);
    if (c && !out.includes(c)) out.push(c);
    if (out.length >= 10) break;
  }
  return out;
}
