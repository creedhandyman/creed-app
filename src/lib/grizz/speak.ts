/**
 * Ask Grizz — reading an answer aloud (the phone's own voice, no AI call and
 * nothing sent anywhere). Off until the person turns it on in the chat; the
 * choice is kept on this phone.
 *
 * Grizz speaks as a deep-voiced man: `pickVoice` chooses a man's voice when
 * the phone has one, and the pitch is lowered either way.
 *
 * `speakable` is the rule for WHAT is read: the words as shown, without the
 * link markup, bold marks or list dashes, and not past a sensible length.
 */
import type { Block } from "./turn";

/** Longest answer read in full; past it, reading stops at a sentence end. */
export const MAX_SPOKEN_CHARS = 700;
const VOICE_KEY = "c_grizz_voice";

export function speakable(text: string): string {
  let s = String(text || "")
    // [[job:<id>|label]] / [[open:...|label]] → the label. An id is never read.
    .replace(/\[\[(?:job|open):[^\]|]*\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[[^\]]*\]\]/g, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/[*_`#›]/g, "")
    // List lines become sentences so the voice pauses between them.
    .split(/\n+/).map((l) => l.replace(/^\s*(?:[-•]|\d+[.)])\s+/, "").trim()).filter(Boolean)
    .map((l) => (/[.!?:;,]$/.test(l) ? l : `${l}.`)).join(" ")
    .replace(/\s+/g, " ").trim();
  if (s.length > MAX_SPOKEN_CHARS) {
    const cut = s.slice(0, MAX_SPOKEN_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    s = end > 200 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}.`;
  }
  return s;
}

/** The words of one Grizz turn (tool calls are not read). */
export function turnText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return (content as Block[]).filter((b) => b && b.type === "text").map((b) => (b as { text?: unknown }).text).filter((x): x is string => typeof x === "string").join("\n").trim();
}

// ── Grizz's voice: a deep man's voice ───────────────────────────────────────

/** A little lower than the phone's normal pitch (1), and a touch slower.
 *  Only a little: pushing the pitch far down is what makes a phone voice
 *  sound like a robot (it was 0.55 at first; eased 2026-12-02). */
export const GRIZZ_PITCH = 0.8;
export const GRIZZ_RATE = 0.95;
/** A real man's voice is already low: barely touched. */
export const GRIZZ_PITCH_MALE = 0.92;

export interface VoiceLike { name: string; lang: string; voiceURI?: string; localService?: boolean }

// Names phones and computers give their men's voices (Windows, Apple, Chrome,
// Samsung), and the codes Android's Google voices use for theirs.
const MALE = /\b(male|man|david|mark|guy|george|ryan|james|daniel|alex|fred|aaron|arthur|gordon|oliver|thomas|tom|eddy|reed|rocko|grandpa|ralph|bruce|albert|jorge|juan|diego|carlos|pablo|raul|alvaro|andres|enrique)\b|-x-(iom|iol|tpd|esd|esf|eed|eef|rjs)\b/i;
const FEMALE = /\b(female|woman|zira|aria|jenny|samantha|victoria|karen|moira|tessa|susan|hazel|allison|ava|paulina|monica|sabina|helena|laura|grandma)\b/i;

// The better-sounding voices a phone or browser may have ("Enhanced" /
// "Premium" on Apple, "Natural" / "Online" on Microsoft, "Neural" elsewhere).
const SMOOTH = /natural|neural|enhanced|premium|online|wavenet|studio/i;
export const isSmoothVoice = (v: VoiceLike): boolean => SMOOTH.test(`${v.name} ${v.voiceURI || ""}`);

export function isMaleVoice(v: VoiceLike): boolean {
  const id = `${v.name} ${v.voiceURI || ""}`;
  return MALE.test(id) && !FEMALE.test(id);
}

/**
 * The voice Grizz uses for a language: a man's voice in that language, the
 * smoother kind first, then the exact region (en-US before en-GB, es-US /
 * es-MX before es-ES). No man's voice: the smoothest voice in the language,
 * else null (the phone's default). `male` on the result says which it was.
 */
export function pickVoice<T extends VoiceLike>(voices: T[], lang: string): T | null {
  const want = lang === "es" ? "es" : "en";
  const regions = want === "es" ? ["es-us", "es-mx"] : ["en-us"];
  const norm = (l: string) => String(l || "").replace("_", "-").toLowerCase();
  const inLang = voices.filter((v) => norm(v.lang).startsWith(want));
  const rank = (v: T) => (isSmoothVoice(v) ? 0 : 2) + (regions.some((r) => norm(v.lang).startsWith(r)) ? 0 : 1);
  const best = (list: T[]) => [...list].sort((a, b) => rank(a) - rank(b))[0];
  const men = inLang.filter(isMaleVoice);
  if (men.length) return best(men);
  // No man's voice: a smooth voice that isn't plainly a woman's beats the default.
  const smooth = inLang.filter((v) => isSmoothVoice(v) && !FEMALE.test(`${v.name} ${v.voiceURI || ""}`));
  return smooth.length ? best(smooth) : null;
}

/**
 * An answer cut into pieces to speak one after another: whole sentences,
 * joined up to about 200 characters, with a SHORT first piece so the voice
 * starts quickly while the rest is still being made.
 */
export function spokenChunks(words: string, first = 50, rest = 200): string[] {
  // A sentence ends at . ! ? followed by a space or the end, so "$1,250.50" stays whole.
  const sentences = String(words || "").match(/\S[\s\S]*?(?:[.!?]+["')\]]*(?=\s|$)|$)/g) || [];
  const out: string[] = [];
  let cur = "";
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s) continue;
    const max = out.length === 0 ? first : rest;
    if (cur && `${cur} ${s}`.length > max) { out.push(cur); cur = s; }
    else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

// ── The phone's voice ───────────────────────────────────────────────────────

export function canSpeak(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
}

export function voiceOn(): boolean {
  try { return canSpeak() && localStorage.getItem(VOICE_KEY) === "1"; } catch { return false; }
}

export function setVoiceOn(on: boolean): void {
  try { localStorage.setItem(VOICE_KEY, on ? "1" : "0"); } catch { /* storage blocked */ }
  if (!on) stopSpeaking();
}

export function stopSpeaking(): void {
  try { if (canSpeak()) window.speechSynthesis.cancel(); } catch { /* */ }
}

/**
 * Phones only let a page talk after a tap. Called from the tap that turns the
 * voice on and from each send, so the answer that arrives later may be read.
 */
export function primeVoice(): void {
  try {
    if (!canSpeak()) return;
    // Phones load their list of voices late: asking now has it ready in time.
    window.speechSynthesis.getVoices();
    const u = new SpeechSynthesisUtterance("");
    u.volume = 0;
    window.speechSynthesis.speak(u);
  } catch { /* */ }
}

export function speak(text: string, lang: string): void {
  const words = speakable(text);
  if (!words || !canSpeak()) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(words);
    u.lang = lang === "es" ? "es-US" : "en-US";
    const man = pickVoice(window.speechSynthesis.getVoices(), lang);
    if (man) { u.voice = man; u.lang = man.lang; }
    u.pitch = man && isMaleVoice(man) ? GRIZZ_PITCH_MALE : GRIZZ_PITCH;
    u.rate = GRIZZ_RATE;
    window.speechSynthesis.speak(u);
  } catch { /* no voice on this phone: the answer is still on screen */ }
}
