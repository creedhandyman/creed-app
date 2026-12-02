/**
 * Ask Grizz — reading an answer aloud (the phone's own voice, no AI call and
 * nothing sent anywhere). Off until the person turns it on in the chat; the
 * choice is kept on this phone.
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
    window.speechSynthesis.speak(u);
  } catch { /* no voice on this phone: the answer is still on screen */ }
}
