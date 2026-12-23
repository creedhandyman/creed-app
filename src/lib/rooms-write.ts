/**
 * Write a job's `rooms` blob only if it's still the one we read, so two phones
 * saving the same job in the same moment can't erase each other: the second
 * one finds the blob changed, reads it again and puts its change on top.
 * Used by every browser writer of the blob (job-write-client, wo-queue).
 *
 * The blob goes back as the filter while it fits in a URL (blob-guard.ts); a
 * bigger job is written without it, as before. Closing that too needs a version
 * column (a migration).
 */
import { supabase } from "./supabase";
import { blobGuard, whereBlobIs } from "./blob-guard";

/** "changed" = somebody else wrote it since `was` was read: nothing written.
 *  `force` writes regardless (the filter can't match this text). Throws on any
 *  database / network error. */
export async function writeRooms(jobId: string, rooms: string, was: unknown, force = false): Promise<"ok" | "changed"> {
  const plain = force || blobGuard(was).op === "none";
  const q = supabase.from("jobs").update({ rooms } as never).eq("id", jobId);
  if (plain) {
    const { error } = await q;
    if (error) throw error;
    return "ok";
  }
  const { data, error } = await whereBlobIs(q, was).select("id");
  if (error) throw error;
  return (data as unknown[] | null)?.length ? "ok" : "changed";
}

/** With no session supabase-js asks as a stranger and gets empty answers, which
 *  would read as "that job is gone". Queues check this before trusting one. */
export async function signedInAs(userId: string | null): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getSession();
    return !!data.session && (!userId || data.session.user.id === userId);
  } catch { return false; }
}

/** Who's signed in on this phone (the saved profile; no store import here). */
export function phoneUserId(): string | null {
  try { return (JSON.parse(localStorage.getItem("c_user") || "null") as { id?: string } | null)?.id || null; } catch { return null; }
}
