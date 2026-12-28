// The cooldown (lib/review-cooldown) read from the database, for the cron.

import type { SupabaseClient } from "@supabase/supabase-js";
import { lastAskedAt, REVIEW_COOLDOWN_DAYS, reviewKeys, type AskedJob, type ReviewContact } from "./review-cooldown";

/** Why this request should not be sent, or null. Throws if the history can't
 *  be read: better a visible failure than a second ask. */
export async function alreadyAskedReason(
  supabase: SupabaseClient,
  orgId: string,
  rooms: unknown,
  customer: ReviewContact | null | undefined,
  customerId: string | null | undefined,
  now = Date.now(),
): Promise<string | null> {
  const since = new Date(now - REVIEW_COOLDOWN_DAYS * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("jobs")
    .select("rooms, customer_id, review_requested_at")
    .eq("org_id", orgId)
    .gte("review_requested_at", since);
  if (error) throw new Error(`Couldn't check past review requests: ${error.message}`);
  const jobs = (data || []) as AskedJob[];
  if (!jobs.length) return null;

  const ids = Array.from(new Set(jobs.map((j) => j.customer_id).filter(Boolean) as string[]));
  const byId = new Map<string, ReviewContact>();
  if (ids.length) {
    const res = await supabase.from("customers").select("id, phone, email").in("id", ids);
    if (res.error) throw new Error(`Couldn't check past review requests: ${res.error.message}`);
    for (const c of (res.data || []) as (ReviewContact & { id: string })[]) byId.set(c.id, c);
  }

  const last = lastAskedAt(reviewKeys(rooms, customerId, customer), jobs, (id) => byId.get(id), now);
  if (!last) return null;
  const day = new Date(last).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" });
  return `Not sent: already asked on ${day}. Each person is asked once every 6 months.`;
}
