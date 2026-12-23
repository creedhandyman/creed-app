"use client";
/**
 * Production wiring for job-write.ts: the browser's Supabase client on the
 * remote side, the Zustand store on the local side. Screens and queues import
 * `patchBlob` / `runSerialized` / `settled` from HERE (one writer instance, so
 * one queue per job for the whole app).
 */
import { reportDbError, supabase } from "./supabase";
import { useStore } from "./store";
import { tryReadBlob } from "./job-blob";
import { createBlobWriter, SKIP as SKIPPED, type BlobLocal, type BlobRemote, type Change } from "./job-write";
import { writeRooms } from "./rooms-write";
import { jobSerial } from "./job-serial";
import { isNetworkError } from "./net-error";

export { SKIP, addPhoto, removePhoto, type Change, type WriteResult } from "./job-write";

const remote: BlobRemote = {
  async read(jobId) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) throw new Error("offline");
    const { data, error } = await supabase.from("jobs").select("rooms").eq("id", jobId).maybeSingle();
    if (error) throw error;
    return data ? { rooms: (data as { rooms: unknown }).rooms } : null;
  },
  async write(jobId, rooms, was, force) {
    try {
      return (await writeRooms(jobId, rooms, was, force)) === "ok" || "changed";
    } catch (err) {
      reportDbError("jobs", "update", err); // tell the person it didn't save
      if (typeof navigator !== "undefined" && navigator.onLine === false) throw err;
      return false;
    }
  },
};

/** For the queues (photos, notes): they keep the change and try again, so a
 *  failure isn't news and nothing pops up. */
const quiet: BlobRemote = {
  read: remote.read,
  async write(jobId, rooms, was, force) {
    try {
      return (await writeRooms(jobId, rooms, was, force)) === "ok" || "changed";
    } catch (err) {
      if (isNetworkError(err)) throw err;
      // eslint-disable-next-line no-console
      console.error("[job-write] queued write refused:", err);
      return false;
    }
  },
};

const local: BlobLocal = {
  get(jobId) {
    const j = useStore.getState().jobs.find((x) => x.id === jobId);
    return j ? tryReadBlob(j.rooms) ?? {} : null;
  },
  merge(jobId, delta) {
    useStore.setState((st) => ({
      jobs: st.jobs.map((j) => {
        if (j.id !== jobId) return j;
        const cur = tryReadBlob(j.rooms);
        if (!cur && j.rooms) return j; // unreadable — leave the screen copy alone
        return { ...j, rooms: JSON.stringify({ ...(cur ?? {}), ...delta }) };
      }),
    }));
  },
};

// The shared queue: wo-queue's tick flush waits behind these writes too.
const writer = createBlobWriter(remote, local, jobSerial);
export const patchBlob = writer.patchBlob;
export const runSerialized = writer.runSerialized;
export const settled = writer.settled;

/** patchBlob for the queues: no pop-up when it fails, and the screen copy is
 *  left alone (applyLocal, once it's really written). Same per-job queue. */
export const patchQuietly = createBlobWriter(quiet, undefined, jobSerial).patchBlob;

/** Change the screen's copy only. */
export function applyLocal(jobId: string, change: Change): void {
  const blob = local.get(jobId);
  if (!blob) return;
  const d = typeof change === "function" ? change(blob) : change;
  if (d !== SKIPPED) local.merge(jobId, d);
}
