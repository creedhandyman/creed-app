import type { SupabaseClient } from "@supabase/supabase-js";
import { readBlob } from "@/lib/job-blob";

/** The same request again within this long is a resend, not a second job. */
export const RESEND_MS = 10 * 60 * 1000;

export interface RecentLead {
  client?: string | null;
  property?: string | null;
  customer_id?: string | null;
  address_id?: string | null;
  /** The job's blob, read. */
  blob: { leadDescription?: unknown; leadPhotos?: unknown; leadFrom?: unknown; booking?: { date?: unknown; start?: unknown } };
}

/**
 * A customer's request saved, but the answer never reached their phone, so
 * they sent it again. True when a request from the last few minutes is this
 * same one: the route then says "got it" instead of saving (and alerting)
 * twice, or telling a booker that someone took the time they already hold.
 * A failed look-up is false: a request is never dropped over this check.
 */
export async function alreadySent(
  supabase: SupabaseClient,
  orgId: string,
  same: (lead: RecentLead) => boolean,
  nowMs: number = Date.now(),
): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from("jobs")
      .select("client, property, customer_id, address_id, rooms")
      .eq("org_id", orgId)
      .eq("status", "lead")
      .gte("created_at", new Date(nowMs - RESEND_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return false;
    return (data || []).some((r) => same({ ...r, blob: (readBlob(r.rooms) || {}) as RecentLead["blob"] }));
  } catch {
    return false;
  }
}

export const samePhotos = (a: unknown, b: string[]): boolean => JSON.stringify(a || []) === JSON.stringify(b);
