import { blobGuard, whereBlobIs, BLOB_GUARD_MAX } from "@/lib/blob-guard";

describe("blobGuard — the 'blob unchanged' filter only while it fits in a URL", () => {
  it("a NULL blob → IS NULL", () => {
    expect(blobGuard(null)).toEqual({ op: "is" });
    expect(blobGuard(undefined)).toEqual({ op: "is" });
  });

  it("a small blob → equal to exactly that text", () => {
    const rooms = JSON.stringify({ rooms: [], jobNotes: "gate 4411" });
    expect(blobGuard(rooms)).toEqual({ op: "eq", value: rooms });
  });

  it("measures the ENCODED size (quotes, spaces and punctuation grow in a URL)", () => {
    // 10,000 raw chars of JSON punctuation encode to ~30,000: too big.
    const punct = JSON.stringify({ s: "\",:{} ".repeat(1700) });
    expect(punct.length).toBeLessThan(BLOB_GUARD_MAX);
    expect(blobGuard(punct)).toEqual({ op: "none" });
    // Plain letters encode 1:1: just under the cap still filters.
    const plain = "a".repeat(BLOB_GUARD_MAX - "rooms=eq.".length);
    expect(blobGuard(plain).op).toBe("eq");
    expect(blobGuard(plain + "a").op).toBe("none");
  });

  it("whereBlobIs applies it to a query (or leaves the query alone)", () => {
    const calls: string[] = [];
    const q = { is: (c: string) => { calls.push(`is ${c}`); return q; }, eq: (c: string) => { calls.push(`eq ${c}`); return q; } };
    whereBlobIs(q, null);
    whereBlobIs(q, "{}");
    whereBlobIs(q, "a".repeat(BLOB_GUARD_MAX * 2));
    expect(calls).toEqual(["is rooms", "eq rooms"]);
  });
});
