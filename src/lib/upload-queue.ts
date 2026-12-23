/**
 * The rules of the photo / receipt upload queue, apart from where it's stored
 * and how it's sent (offline-uploads.ts wires those to IndexedDB and Supabase),
 * so they can be tested: src/__tests__/upload-queue.test.ts.
 *
 *  - Saved FIRST, sent second: a picture is on the phone's disk before any
 *    network call, so closing the app mid-upload loses nothing.
 *  - NEVER dropped by itself. No signal: stop and keep everything. Any other
 *    refusal (server error, expired login): keep that one, try the others, and
 *    try it again later, less and less often. Only the person can discard it.
 *  - Sent by ONE sender at a time: calls join the running pass, and `lock`
 *    keeps a second tab out.
 *  - Belongs to who took it: someone else signing in on this phone neither
 *    sees nor sends it.
 */
export interface QueuedUpload {
  id: string;
  kind: "job-photo" | "receipt";
  blob: Blob;
  meta: Record<string, unknown>;
  ts: number;
  /** Who queued it. Missing on rows from before 2026-12-23. */
  userId?: string;
  /** Refusals that weren't about the signal. */
  tries?: number;
  nextTry?: number;
}

export interface UploadStore {
  all(): Promise<QueuedUpload[]>;
  /** false = it did NOT get saved. */
  put(row: QueuedUpload): Promise<boolean>;
  del(id: string): Promise<void>;
}

/** done: it's on the server (or its job is gone). `after` runs once the row has
 *  left the queue: extras that must not be repeated. */
export type SendResult = { state: "done"; after?: () => Promise<void> } | { state: "network" } | { state: "refused" };

export interface UploadDeps {
  store: UploadStore;
  /** `remember` saves progress on the row, so a retry carries on from there.
   *  `wanted` = the person hasn't deleted it while it was going up. */
  send(item: QueuedUpload, remember: (meta: Record<string, unknown>) => Promise<void>, wanted: () => Promise<boolean>): Promise<SendResult>;
  userId(): string | null;
  /** Online and signed in as `userId()`. */
  ready(): Promise<boolean>;
  /** Run `task` unless another tab is already sending. */
  lock(task: () => Promise<void>): Promise<void>;
  newId(): string;
  now?(): number;
  onChange?(): void;
}

/** Plenty for a day with no signal, not enough to fill a phone. */
export const MAX_QUEUE = 150;
/** Refused this often = tell the person, don't just say "waiting". */
export const STUCK_AFTER = 3;
export const retryDelay = (tries: number) => Math.min(10 * 60_000, 15_000 * 2 ** tries);

export function createUploadQueue(d: UploadDeps) {
  const now = () => (d.now ?? Date.now)();
  const mine = (r: QueuedUpload) => !r.userId || r.userId === d.userId();
  const list = async () => (await d.store.all()).filter(mine).sort((a, b) => a.ts - b.ts);

  /** Save one. null = not saved (full, or the phone refused). */
  async function add(kind: QueuedUpload["kind"], blob: Blob, meta: Record<string, unknown>): Promise<string | null> {
    if ((await d.store.all()).length >= MAX_QUEUE) return null;
    const id = d.newId();
    if (!(await d.store.put({ id, kind, blob, meta, ts: now(), userId: d.userId() ?? undefined }))) return null;
    d.onChange?.();
    return id;
  }

  async function remove(id: string): Promise<void> {
    await d.store.del(id);
    d.onChange?.();
  }

  /** false = the signal is gone: no point in another go right now. */
  async function pass(force: boolean): Promise<boolean> {
    if (!(await d.ready())) return false;
    for (const { id } of await list()) {
      // Read it again: it may have been discarded, or sent by another tab.
      const item = (await list()).find((r) => r.id === id);
      if (!item || (!force && (item.nextTry ?? 0) > now())) continue;
      const wanted = async () => (await list()).some((x) => x.id === id);
      const remember = async (meta: Record<string, unknown>) => {
        item.meta = { ...item.meta, ...meta };
        if (await wanted()) await d.store.put(item);
      };
      let r: SendResult;
      try { r = await d.send(item, remember, wanted); } catch { r = { state: "refused" }; }
      if (r.state === "network") return false;
      if (r.state === "refused") {
        const tries = (item.tries ?? 0) + 1;
        // Discarded while it was being sent: don't bring it back.
        if (await wanted()) await d.store.put({ ...item, tries, nextTry: now() + retryDelay(tries) });
        d.onChange?.();
        continue;
      }
      await d.store.del(id);
      d.onChange?.();
      if (r.after) await r.after().catch(() => {});
    }
    return true;
  }

  let running: Promise<void> | null = null;
  let again = false;
  let force = false;
  /** Send what's waiting. Anything added meanwhile is sent before it resolves.
   *  (Unless there's no signal: then it resolves with things still waiting.)
   *  `now` = also retry the ones that were refused a moment ago. */
  function flush(opts?: { now?: boolean }): Promise<void> {
    again = true;
    if (opts?.now) force = true;
    if (!running) {
      running = (async () => {
        try {
          let signal = true;
          // Without a signal, stop here even if someone asked meanwhile, or
          // whoever is waiting for the answer would wait until it's back.
          while (again && signal) {
            const f = force;
            again = force = false;
            await d.lock(async () => { signal = await pass(f); });
          }
        } finally { running = null; }
      })();
    }
    return running;
  }

  /** Signing out: drop everything that's `userId`'s (or nobody's). */
  async function clear(userId?: string): Promise<void> {
    for (const r of await d.store.all()) if (!r.userId || r.userId === userId) await d.store.del(r.id);
    d.onChange?.();
  }

  return { add, remove, list, flush, clear };
}
