/**
 * Photos and receipts that survive no signal: kept in IndexedDB on the phone
 * first, sent when they can be (images are far too big for localStorage).
 * This file is the wiring; the rules (never dropped, one sender at a time,
 * whose they are, when to try again) are in upload-queue.ts, with tests.
 *   - "job-photo": upload to the public `receipts` bucket, then add it to the
 *                  job's rooms.photos.
 *   - "receipt":   uploadReceiptPrivate, then insert the receipt row, then the
 *                  AI read-out (once, after the row has left the queue).
 *
 * Nothing goes up twice: a photo keeps ONE path picked when it was taken
 * ("already there" = an earlier try got through) and is added to the job by
 * url only if it's missing; a receipt keeps its row id, and the file it already
 * uploaded.
 */
"use client";
import { supabase } from "./supabase";
import { signReceiptPaths, uploadReceiptPrivate } from "./receipt-storage";
import { scanReceipt, receiptNote, learnFromReceipt, logReceiptItems } from "./receipt-scan";
import { patchQuietly, applyLocal, addPhoto } from "./job-write-client";
import { storedItems } from "./receipt-lines";
import { isNetworkError, withTimeout } from "./net-error";
import { phoneUserId, signedInAs } from "./rooms-write";
import { createUploadQueue, STUCK_AFTER, type QueuedUpload, type SendResult } from "./upload-queue";

export { isNetworkError };

const DB_NAME = "creed-uploads";
const STORE = "uploads";
/** A photo is under 1 MB: slower than this and the signal isn't really there. */
const SEND_MS = 90_000;

function rid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return "u-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function idbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readAll(): Promise<QueuedUpload[]> {
  if (!idbAvailable()) return Promise.resolve([]);
  return openDb()
    .then(
      (dbi) =>
        new Promise<QueuedUpload[]>((resolve) => {
          const tx = dbi.transaction(STORE, "readonly");
          const req = tx.objectStore(STORE).getAll();
          req.onsuccess = () => resolve((req.result as QueuedUpload[]) || []);
          tx.oncomplete = tx.onabort = () => { dbi.close(); resolve([]); };
        }),
    )
    .catch(() => []);
}

/** Resolves true only once the change is really on the phone's disk. */
function change(run: (store: IDBObjectStore) => void): Promise<boolean> {
  if (!idbAvailable()) return Promise.resolve(false);
  return openDb()
    .then(
      (dbi) =>
        new Promise<boolean>((resolve) => {
          const tx = dbi.transaction(STORE, "readwrite");
          tx.oncomplete = () => { dbi.close(); resolve(true); };
          tx.onabort = () => { dbi.close(); resolve(false); };
          run(tx.objectStore(STORE));
        }),
    )
    .catch(() => false);
}

const publicUrlOf = (path: string) => supabase.storage.from("receipts").getPublicUrl(path).data.publicUrl;
const failed = (err: unknown): SendResult => ({ state: isNetworkError(err) ? "network" : "refused" });

/** Upload one job photo and put it on the job. Also used without the queue,
 *  when the phone can't store anything. */
export async function sendJobPhoto(blob: Blob, meta: Record<string, unknown>, wanted?: () => Promise<boolean>): Promise<SendResult> {
  const jobId = String(meta.jobId || "");
  const path = String(meta.path || "");
  if (!jobId || !path) return { state: "done" }; // malformed: nothing to send
  try {
    const { error } = await withTimeout(supabase.storage.from("receipts").upload(path, blob, { contentType: blob.type || "image/jpeg" }), SEND_MS);
    // This path is ours alone: "already exists" = an earlier try got through.
    const e = error as { statusCode?: string | number; error?: string; message?: string } | null;
    if (e && String(e.statusCode) !== "409" && !/already exists|duplicate/i.test(`${e.error} ${e.message}`)) throw error;
  } catch (err) {
    console.warn("[offline-uploads] photo upload didn't go through:", err);
    return failed(err);
  }
  if (wanted && !(await wanted())) { // deleted while it was going up
    await supabase.storage.from("receipts").remove([path]).catch(() => {});
    return { state: "done" };
  }
  const photo = addPhoto({ url: publicUrlOf(path), label: "", type: String(meta.tag || "work") });
  const r = await patchQuietly(jobId, photo);
  if (r.ok) { applyLocal(jobId, photo); return { state: "done" }; }
  if (r.reason === "no-job") return { state: "done" }; // the job was deleted
  return { state: r.reason === "network" ? "network" : "refused" };
}

async function sendReceipt(item: QueuedUpload, remember: (meta: Record<string, unknown>) => Promise<void>): Promise<SendResult> {
  const jobId = String(item.meta.jobId || "");
  const orgId = item.meta.orgId ? String(item.meta.orgId) : undefined;
  const receiptId = String(item.meta.receiptId || "");
  if (!jobId || !receiptId) return { state: "done" }; // malformed
  let path = item.meta.sentPath ? String(item.meta.sentPath) : "";
  let url = "";
  try {
    if (!path) {
      const file = new File([item.blob], String(item.meta.name || "receipt.jpg"), { type: String(item.meta.type || "image/jpeg") });
      ({ path, url } = await withTimeout(uploadReceiptPrivate(file, jobId), SEND_MS));
      await remember({ sentPath: path }); // a retry carries on from here
    }
    // By its own id, and never over a row that's already there (someone may
    // have typed the total in since an earlier try).
    const { error } = await supabase.from("receipts").upsert(
      {
        id: receiptId,
        job_id: jobId,
        ...(orgId ? { org_id: orgId } : {}),
        note: "Receipt",
        amount: 0,
        receipt_date: String(item.meta.receiptDate || new Date().toLocaleDateString()),
        photo_url: path,
      } as never,
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) throw error;
  } catch (err) {
    console.warn("[offline-uploads] receipt didn't go through:", err);
    return failed(err);
  }
  return { state: "done", after: () => readReceipt(item, receiptId, jobId, path, url) };
}

/** Scan a receipt that's now saved, like an online one. Best effort. */
async function readReceipt(item: QueuedUpload, receiptId: string, jobId: string, path: string, signed: string): Promise<void> {
  // Fill in the note + total and teach the quoting AI the item prices. The
  // image + row are already saved and off the queue, so this can't run twice.
  try {
    const scan = await scanReceipt([signed || (await signReceiptPaths([path]))[path]]);
    const note = receiptNote(scan);
    const patch: Record<string, unknown> = {};
    if (note) patch.note = note;
    if (scan.total) patch.amount = scan.total;
    // Date the expense by the PURCHASE date printed on the receipt (the row
    // was inserted with the snap/queue date, which can be days earlier
    // than the replay but still isn't what the receipt says).
    if (scan.date) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scan.date);
      if (m) patch.receipt_date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString();
    }
    if (Object.keys(patch).length) {
      // amount = 0 → only while nobody has typed a total in the meantime.
      await supabase.from("receipts").update(patch as never).eq("id", receiptId).eq("amount", 0);
    }
    // The item list + store, kept so the receipt can be opened again. Its own
    // write: without 20261124_receipt_items.sql only this one fails.
    const kept = storedItems(scan.items);
    if (kept.length) {
      await supabase.from("receipts").update({ items: kept, vendor: scan.vendor.slice(0, 80) || null } as never).eq("id", receiptId);
    }
    await learnFromReceipt(scan, {
      property: item.meta.property ? String(item.meta.property) : null,
      trade: item.meta.trade ? String(item.meta.trade) : null,
    });
    await logReceiptItems(scan, jobId);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[offline-uploads] receipt saved; scan skipped:", err);
  }
}

// ── The queue ────────────────────────────────────────────────────────

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((cb) => cb());
/** Told whenever something joins, leaves or fails in the queue. */
export function onUploadsChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

const queue = createUploadQueue({
  store: { all: readAll, put: (row) => change((st) => { st.put(row); }), del: async (id) => { await change((st) => { st.delete(id); }); } },
  send: (item, remember, wanted) => (item.kind === "receipt" ? sendReceipt(item, remember) : sendJobPhoto(item.blob, item.meta, wanted)),
  userId: phoneUserId,
  ready: async () => navigator.onLine !== false && (await signedInAs(phoneUserId())),
  // A second tab (or the installed app next to a tab) must not send them too.
  lock: async (task) => {
    if (!navigator.locks) return task();
    await navigator.locks.request("creed-uploads", { ifAvailable: true }, async (got) => { if (got) await task(); });
  },
  newId: rid,
  onChange: changed,
});

/** Save a picture on the phone, to be sent by flushUploads. Resolves to its id,
 *  or null when it could NOT be saved (queue full, no storage): tell the user. */
export async function enqueueUpload(kind: QueuedUpload["kind"], blob: Blob, meta: Record<string, unknown>): Promise<string | null> {
  try {
    // Our own copy of the bytes: a picked file can stop being readable once the
    // app has been closed.
    const copy = new Blob([await blob.arrayBuffer()], { type: blob.type || "image/jpeg" });
    return await queue.add(kind, copy, meta);
  } catch { return null; }
}

export const flushUploads = queue.flush;
const discarded = new Set<string>();
/** The person deleted a waiting picture. */
export function removeUpload(id: string): Promise<void> {
  discarded.add(id);
  return queue.remove(id);
}
export const wasDiscarded = (id: string): boolean => discarded.has(id);
export const pendingUploadCount = async (): Promise<number> => (await queue.list()).length;

/** Signing out: only this person's (they were warned). */
export const clearUploads = queue.clear;

export interface WaitingUpload {
  id: string;
  kind: QueuedUpload["kind"];
  jobId: string;
  tag: string;
  blob: Blob;
  /** Where it'll be once it's up (job photos). */
  url: string;
  /** Has a signal but keeps being refused. */
  stuck: boolean;
}
export async function waitingUploads(jobId?: string): Promise<WaitingUpload[]> {
  return (await queue.list())
    .filter((r) => !jobId || r.meta.jobId === jobId)
    .map((r) => ({
      id: r.id, kind: r.kind, jobId: String(r.meta.jobId || ""), tag: String(r.meta.tag || ""), blob: r.blob,
      url: r.meta.path ? publicUrlOf(String(r.meta.path)) : "", stuck: (r.tries ?? 0) >= STUCK_AFTER,
    }));
}
