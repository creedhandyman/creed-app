/**
 * "Only write if the job's blob is still the one I read" (jobs.rooms, a text
 * column) for server routes that rebuild the blob and write it back: the quote
 * approval (api/jobs/approve) and the bank-transfer marker
 * (bank-payment-notify setBankPending).
 *
 * PostgREST sends every filter in the request URL, and Supabase's gateway
 * refuses a URL over about 25 KB with a bare 400 "Bad Request" (measured
 * 2026-12-20: 25,125 chars → 200, 25,250 → 400). Sending a big blob back as
 * the filter made every such write fail: big quotes couldn't be signed online
 * (500 to the customer) and big jobs never got their "bank payment on its way"
 * marker set or cleared. About 60 prod jobs were over the limit.
 *
 * So the blob is only used as the filter while it fits (BLOB_GUARD_MAX, well
 * under the limit to leave room for the rest of the URL). Over it, the write
 * goes without that filter: callers keep their other guards (the approval
 * still requires the blank signature it read, so one approval wins), and the
 * cost is that an office save landing in the same instant can be overwritten
 * on a big job, as before the guard existed. Closing that fully needs a
 * version column or a database function (a migration).
 *
 * PURE (tested in src/__tests__/blob-guard.test.ts).
 */

/** Longest encoded blob sent back as a URL filter. */
export const BLOB_GUARD_MAX = 16_000;

export type BlobGuard =
  | { op: "is" }                 // the blob was NULL: write only while it still is
  | { op: "eq"; value: string }  // write only while it is exactly this text
  | { op: "none" };              // too big to send: no blob filter

/** The filter that means "the blob is still `rooms`", or none when it won't fit. */
export function blobGuard(rooms: unknown): BlobGuard {
  if (rooms == null) return { op: "is" };
  const value = typeof rooms === "string" ? rooms : JSON.stringify(rooms);
  // How supabase-js puts it in the URL (URLSearchParams encoding).
  const encoded = new URLSearchParams({ rooms: `eq.${value}` }).toString().length;
  return encoded <= BLOB_GUARD_MAX ? { op: "eq", value } : { op: "none" };
}

/** Apply blobGuard(rooms) to a query builder. */
export function whereBlobIs<Q extends { is(column: string, value: null): Q; eq(column: string, value: string): Q }>(q: Q, rooms: unknown): Q {
  const g = blobGuard(rooms);
  return g.op === "is" ? q.is("rooms", null) : g.op === "eq" ? q.eq("rooms", g.value) : q;
}
