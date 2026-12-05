/**
 * A customer's usual labor rate, learned from the quotes already sent to them.
 *
 * Bernard bills some accounts below his default (Keyrenter and GRID property
 * at $55/hr while the default is $76) by typing the rate on each quote. When
 * he forgot, or when the AI drafted the quote (website / AppFolio leads), the
 * quote went out at the default: two Keyrenter quotes were sent at $76 in
 * Nov 2026. This reads the customer's recent quotes and returns the per-quote
 * rate they keep getting, so a NEW quote (or a lead's first draft) starts
 * there. Saved quotes are never repriced (they keep their own rates).
 *
 * Rule: among the customer's last 6 priced quotes (newest first), the most
 * common hand-set rate wins when it was used at least twice AND at least as
 * often as the default was. No migration: it reads `laborRate` off each
 * quote's blob through the shared reader.
 */
import { readBlob } from "./job-blob";
import { readLaborRate } from "./quote-blob";

export interface RateHistoryJob {
  id?: string;
  customer_id?: string | null;
  client?: string | null;
  status?: string | null;
  archived?: boolean | null;
  created_at?: string | null;
  rooms?: unknown;
}

/** "GRID property " / "Grid Property" / "grid-property" → "gridproperty". */
export const normClient = (s: string | null | undefined) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const LOOKBACK = 6;

export interface CustomerRate { rate: number; uses: number; of: number }

export function customerRateFromHistory(
  jobs: RateHistoryJob[],
  who: { customerId?: string | null; client?: string | null; excludeJobId?: string | null },
  defaultRate: number,
): CustomerRate | null {
  const name = normClient(who.client);
  if (!who.customerId && name.length < 3) return null;
  const mine = jobs.filter((j) => {
    if (!j || j.archived || j.status === "lead" || (who.excludeJobId && j.id === who.excludeJobId)) return false;
    if (who.customerId && j.customer_id === who.customerId) return true;
    return name.length >= 3 && normClient(j.client) === name;
  });
  const priced: (number | null)[] = [];
  for (const j of [...mine].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))) {
    const blob = readBlob(j.rooms) as Record<string, unknown>;
    if (!Array.isArray(blob.rooms) || !blob.rooms.length) continue; // never priced
    priced.push(readLaborRate(blob.laborRate));
    if (priced.length >= LOOKBACK) break;
  }
  if (!priced.length) return null;
  const counts = new Map<number, number>();
  let defaults = 0;
  for (const r of priced) {
    if (r == null || r === defaultRate) defaults++;
    else counts.set(r, (counts.get(r) || 0) + 1);
  }
  let best: [number, number] | null = null;
  for (const [rate, n] of counts) if (!best || n > best[1]) best = [rate, n];
  if (!best || best[1] < 2 || best[1] < defaults) return null;
  return { rate: best[0], uses: best[1], of: priced.length };
}
