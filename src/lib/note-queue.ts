"use client";
/**
 * Job notes that survive no signal and a closed app.
 *
 * Every keystroke is saved on the phone at once (localStorage, one entry per
 * job); a moment later the entry is written to the job and leaves the queue.
 * No signal: it stays, is laid over whatever the app loads (applyNotePending)
 * and is sent when the signal is back.
 *
 * Two phones on the same note: an entry remembers the text it started from
 * (`base`), so when the job's note has changed meanwhile the lines the OTHER
 * phone added are kept (mergeNote). Nobody's words are ever overwritten; at
 * worst a line both people changed shows up in both versions.
 */
import { patchQuietly, applyLocal } from "./job-write-client";
import { tryReadBlob } from "./job-blob";
import { phoneUserId, signedInAs } from "./rooms-write";

export interface PendingNote {
  qid: string;
  jobId: string;
  /** What the note said when this person started typing. */
  base: string;
  text: string;
  /** Texts already sent whose answer never came back: our own words, not
   *  another person's, if they turn up on the server. */
  tried?: string[];
  ts: number;
  userId?: string;
}

const KEY = "c_note_queue";
const lines = (s: string) => s.split("\n").map((l) => l.trim());

/** Pure: what the job's note should say, given this phone's edit and what the
 *  server has now. Safe to repeat. */
export function mergeNote({ base, text, tried = [] }: Pick<PendingNote, "base" | "text" | "tried">, server: string): string {
  if (server === text || server === base) return text;
  const ours = new Set([base, text, ...tried].flatMap(lines));
  const theirs = server.split("\n").filter((l) => l.trim() && !ours.has(l.trim()));
  if (!theirs.length) return text;
  return [text.trimEnd(), ...theirs].filter(Boolean).join("\n");
}

function readAll(): PendingNote[] {
  try { return JSON.parse(localStorage.getItem(KEY) || "[]") as PendingNote[]; } catch { return []; }
}
const isMine = (e: PendingNote) => !e.userId || e.userId === phoneUserId();
const read = () => readAll().filter(isMine);

type Sent = { jobId: string; text: string };
const listeners = new Set<(sent?: Sent) => void>();
/** Told whenever the queue changes; `sent` when a note reached the job. */
export function onNotesChange(cb: (sent?: Sent) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** false = the phone's storage refused it. */
function write(q: PendingNote[], sent?: Sent): boolean {
  let ok = true;
  try { localStorage.setItem(KEY, JSON.stringify(q)); } catch { ok = false; }
  listeners.forEach((cb) => cb(sent));
  return ok;
}

const same = (a: PendingNote, jobId: string) => a.jobId === jobId && isMine(a);
export const pendingNote = (jobId: string): PendingNote | undefined => read().find((e) => e.jobId === jobId);
export const notePendingCount = (): number => (typeof window === "undefined" ? 0 : read().length);
/** Signing out (they were warned): only this person's. */
export const clearNotes = (userId?: string): void => { write(readAll().filter((e) => !!e.userId && e.userId !== userId)); };

/** Keep `text` as the note for this job. `base` = what the box said before
 *  (ignored while an earlier edit is still waiting: that one's base counts). */
export function queueNote(jobId: string, text: string, base: string): boolean {
  const q = readAll();
  const old = q.find((e) => same(e, jobId));
  const rest = q.filter((e) => e !== old);
  const from = old?.base ?? base;
  // (Not while the old text is on its way: that must be put right after.)
  if (text === from && !old?.tried?.length && sending !== jobId) return old ? write(rest) : true; // typed back to what it was
  return write([...rest, {
    qid: `${Date.now()}-${Math.random().toString(36).slice(2)}`, jobId, base: from, text,
    ...(old?.tried?.length ? { tried: old.tried } : {}), ts: Date.now(), userId: phoneUserId() ?? undefined,
  }]);
}

/** Lay waiting notes over loaded jobs (server data or the offline copy). */
export function applyNotePending<T extends { id: string; rooms?: unknown }>(jobs: T[]): T[] {
  const q = typeof window === "undefined" ? [] : read();
  if (!q.length) return jobs;
  return jobs.map((j) => {
    const e = q.find((x) => x.jobId === j.id);
    if (!e) return j;
    const d = (j.rooms ? tryReadBlob(j.rooms) : {}) as Record<string, unknown> | null;
    if (!d) return j; // can't be read: leave it alone
    return { ...j, rooms: JSON.stringify({ ...d, jobNotes: mergeNote(e, noteOf(d)) }) };
  });
}
const noteOf = (d: Record<string, unknown>) => (typeof d.jobNotes === "string" ? d.jobNotes : "");

/** The job whose note is on its way right now. */
let sending = "";
let chain: Promise<unknown> = Promise.resolve();
/** Send waiting notes. Resolves to how many are still waiting. */
export function flushNotes(): Promise<number> {
  const run = chain.then(flushNow, flushNow);
  chain = run.catch(() => 0);
  return run;
}

async function flushNow(): Promise<number> {
  if (!read().length) return 0;
  if (navigator.onLine === false || !(await signedInAs(phoneUserId()))) return read().length;
  for (const jobId of read().map((e) => e.jobId)) {
    const e = pendingNote(jobId); // the newest text, not the one from the start of the pass
    if (!e) continue;
    let result = e.text;
    sending = jobId;
    const r = await patchQuietly(jobId, (blob) => {
      result = mergeNote(e, noteOf(blob as Record<string, unknown>));
      // About to go out: if the answer gets lost, it's still our own text.
      write(readAll().map((x) => (same(x, jobId) && !x.tried?.includes(e.text) ? { ...x, tried: [...(x.tried || []), e.text].slice(-10) } : x)));
      return { jobNotes: result };
    }).finally(() => { sending = ""; });
    if (r.ok) {
      const q = readAll();
      const cur = q.find((x) => same(x, jobId));
      const typedMore = cur && cur.qid !== e.qid ? { ...cur, base: e.text, tried: undefined } : null;
      applyLocal(jobId, { jobNotes: typedMore ? mergeNote(typedMore, result) : result });
      write([...q.filter((x) => x !== cur), ...(typedMore && typedMore.text !== e.text ? [typedMore] : [])], { jobId, text: e.text });
    } else if (r.reason === "no-job") {
      write(readAll().filter((x) => !same(x, jobId))); // the job was deleted
    } else if (r.reason === "network") break;
  }
  return read().length;
}
