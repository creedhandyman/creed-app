// One review ask per PERSON, not one per work order. A repeat customer, a
// property manager or a tenant with several jobs is left alone for six months
// after being asked. "Person" = the phone / email the request would go to: the
// resident's when the job has one, else the customer's.

import { normalizePhone } from "./phone";
import { residentContact } from "./resident";

export const REVIEW_COOLDOWN_DAYS = 180;

export interface ReviewContact { phone?: string | null; email?: string | null }
export interface AskedJob {
  rooms?: unknown;
  customer_id?: string | null;
  review_requested_at?: string | null;
}

export function reviewKeys(rooms: unknown, customerId: string | null | undefined, customer: ReviewContact | null | undefined): string[] {
  const resident = residentContact(rooms);
  const own = !(resident.phone || resident.email);
  const phone = normalizePhone((own ? customer?.phone : resident.phone) || "");
  const email = ((own ? customer?.email : resident.email) || "").trim().toLowerCase();
  const keys: string[] = [];
  if (phone) keys.push(`p:${phone}`);
  if (email) keys.push(`e:${email}`);
  // The same customer record, even if their number has changed since. Not for
  // a resident: a property manager's next tenant is a different person.
  if (own && customerId) keys.push(`c:${customerId}`);
  return keys;
}

/** When this person was last asked inside the cooldown (ISO), or null. */
export function lastAskedAt(
  keys: string[],
  jobs: AskedJob[],
  customerById: (id: string) => ReviewContact | null | undefined,
  now = Date.now(),
): string | null {
  const wanted = new Set(keys);
  const cutoff = now - REVIEW_COOLDOWN_DAYS * 86_400_000;
  let last: string | null = null;
  for (const job of jobs) {
    const at = job.review_requested_at;
    if (!at || !(Date.parse(at) >= cutoff)) continue;
    if (last && Date.parse(at) <= Date.parse(last)) continue;
    const theirs = reviewKeys(job.rooms, job.customer_id, job.customer_id ? customerById(job.customer_id) : null);
    if (theirs.some((k) => wanted.has(k))) last = at;
  }
  return last;
}
