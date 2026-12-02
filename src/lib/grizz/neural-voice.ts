"use client";
/**
 * Ask Grizz — the smoother voice. An open-source neural voice (Piper) that
 * runs ON THE PHONE: the voice file is downloaded once (about 63 MB, only when
 * the person asks for it), kept in the browser's private storage, and every
 * answer is then spoken on the device. No AI call, no cost per answer, and the
 * words never leave the phone.
 *
 * Voices are chosen for their licence as well as their sound, because Creed is
 * a paid product: `joe` (English, CC0) and `ald` (Mexican Spanish, Unlicense).
 * Do NOT switch to `ryan` (CC BY-NC-SA: non-commercial only).
 *
 * If anything here fails (old phone, no storage, download cut off) the phone's
 * own voice (lib/grizz/speak.ts) is used instead: an answer is never lost.
 */
import { create } from "zustand";
import { speak, speakable, spokenChunks, stopSpeaking } from "./speak";

export const NEURAL_VOICES = { en: "en_US-joe-medium", es: "es_MX-ald-medium" } as const;
/** Size of one voice file, for the "one-time download" line. */
export const NEURAL_MB = 63;
/** Played slightly slow with the pitch following (like a slowed tape): a
 *  little deeper without the robot sound that shifting pitch alone makes. */
export const NEURAL_RATE = 0.93;
const CHOICE_KEY = "c_grizz_voice_hd";

type Status = "none" | "downloading" | "ready" | "failed";
export const useNeuralVoice = create<{ status: Status; pct: number }>(() => ({ status: "none", pct: 0 }));
const voiceFor = (lang: string) => (lang === "es" ? NEURAL_VOICES.es : NEURAL_VOICES.en);

export function neuralSupported(): boolean {
  return typeof window !== "undefined" && typeof WebAssembly === "object" && typeof Audio === "function"
    && !!navigator.storage && typeof navigator.storage.getDirectory === "function";
}

/** "1" = they asked for it, "0" = they said no thanks, "" = not asked yet. */
export function neuralChoice(): string {
  try { return localStorage.getItem(CHOICE_KEY) || ""; } catch { return ""; }
}
export function declineNeural(): void {
  try { localStorage.setItem(CHOICE_KEY, "0"); } catch { /* */ }
}

type Lib = typeof import("@mintplex-labs/piper-tts-web");
let lib: Promise<Lib> | null = null;
const load = () => (lib ??= import("@mintplex-labs/piper-tts-web"));

/** Chat opened: is the voice they asked for already on this phone? */
export async function checkNeural(lang: string): Promise<void> {
  if (!neuralSupported() || neuralChoice() !== "1" || useNeuralVoice.getState().status !== "none") return;
  try {
    const have = await (await load()).stored();
    if (have.includes(voiceFor(lang))) useNeuralVoice.setState({ status: "ready", pct: 100 });
  } catch { /* stays on the phone's own voice */ }
}

/** They tapped "Get it": download the voice file (once), then warm it up. */
export async function getNeural(lang: string): Promise<boolean> {
  if (!neuralSupported() || useNeuralVoice.getState().status === "downloading") return false;
  useNeuralVoice.setState({ status: "downloading", pct: 0 });
  try {
    // NOT the library's download(): it returns before the file is saved, and
    // a voice started then reads an empty file ("No graph was found"). Starting
    // the voice fetches the file, WAITS for the save, then loads it, so
    // "ready" means the engine really runs.
    await session(lang, (p) => {
      if (p.total > 0 && /\.onnx$/.test(p.url)) useNeuralVoice.setState({ pct: Math.min(99, Math.round((p.loaded * 100) / p.total)) });
    });
    try { localStorage.setItem(CHOICE_KEY, "1"); } catch { /* */ }
    useNeuralVoice.setState({ status: "ready", pct: 100 });
    return true;
  } catch {
    await forget(lang);
    useNeuralVoice.setState({ status: "failed", pct: 0 });
    return false;
  }
}

/** Throw the voice file away (cut-off download, damaged file): the offer to
 *  get it comes back, and the phone's own voice is used meanwhile. */
async function forget(lang: string): Promise<void> {
  try { await (await load()).remove(voiceFor(lang)); } catch { /* */ }
  try { localStorage.removeItem(CHOICE_KEY); } catch { /* */ }
}

// ── Speaking ────────────────────────────────────────────────────────────────

type Session = { voiceId: string; predict: (text: string) => Promise<Blob> };
let live: Promise<Session> | null = null;
let liveVoice = "";

type Progress = (p: { url: string; total: number; loaded: number }) => void;
async function session(lang: string, progress?: Progress): Promise<Session> {
  const voiceId = voiceFor(lang);
  if (live && liveVoice === voiceId) return live;
  const tts = await load();
  // The library keeps ONE session and would hand back the old voice's model
  // for a new voice id: drop it when the language changes.
  if (liveVoice && liveVoice !== voiceId) tts.TtsSession._instance = null;
  liveVoice = voiceId;
  live = tts.TtsSession.create({ voiceId, progress }) as Promise<Session>;
  const mine = live;
  // A failed start must not be kept: the library would hand the broken
  // session back for every later try.
  mine.catch((e) => {
    console.warn("[grizz voice] could not start", e);
    if (live === mine) { live = null; liveVoice = ""; tts.TtsSession._instance = null; }
  });
  return mine;
}

/** Answers in a row the smoother voice could not speak. */
let misses = 0;
let player: HTMLAudioElement | null = null;
/** Bumped by every stop / new answer: older speech gives up. */
let turn = 0;
// 44-byte WAV with no samples: lets a tap "unlock" the player on phones.
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YQAAAAA=";

function audio(): HTMLAudioElement {
  if (!player) {
    player = new Audio();
    (player as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false;
  }
  return player;
}

/** Phones only let a page play sound after a tap: called from the tap that
 *  sends a question, so the answer that arrives later may be spoken. */
export function primeNeural(): void {
  if (useNeuralVoice.getState().status !== "ready") return;
  try { const a = audio(); a.src = SILENCE; void a.play().catch(() => {}); } catch { /* */ }
}

function play(blob: Blob, mine: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (mine !== turn) return resolve();
    const a = audio();
    const url = URL.createObjectURL(blob);
    const done = (err?: unknown) => { URL.revokeObjectURL(url); a.onended = null; a.onerror = null; a.onpause = null; if (err) reject(err); else resolve(); };
    a.onended = () => done();
    a.onerror = () => done(new Error("playback"));
    a.onpause = () => { if (mine !== turn) done(); };
    a.src = url;
    a.playbackRate = NEURAL_RATE;
    (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false;
    a.play().catch(done);
  });
}

export function stopAllSpeech(): void {
  turn++;
  try { player?.pause(); } catch { /* */ }
  stopSpeaking();
}

/**
 * Read one answer aloud: the smoother voice when it is on this phone, else
 * the phone's own. Sentence by sentence, so he starts talking after the first
 * sentence is ready while the next one is being made.
 */
export async function sayAnswer(text: string, lang: string): Promise<void> {
  stopAllSpeech();
  if (useNeuralVoice.getState().status !== "ready") return speak(text, lang);
  const chunks = spokenChunks(speakable(text));
  if (!chunks.length) return;
  const mine = turn;
  let started = false;
  try {
    const s = await session(lang);
    let next = s.predict(chunks[0]);
    for (let i = 0; i < chunks.length; i++) {
      const wav = await next;
      if (mine !== turn) return;
      if (i + 1 < chunks.length) { next = s.predict(chunks[i + 1]); next.catch(() => {}); }
      started = true;
      misses = 0;
      await play(wav, mine);
      if (mine !== turn) return;
    }
  } catch (e) {
    console.warn("[grizz voice] fell back to the phone's voice", e);
    // Nothing was heard yet: say it with the phone's own voice instead.
    if (mine === turn && !started) speak(text, lang);
    // Twice in a row: the file on this phone is no good. Start over.
    if (!started && ++misses >= 2) {
      misses = 0;
      await forget(lang);
      useNeuralVoice.setState({ status: "none", pct: 0 });
    }
  }
}
