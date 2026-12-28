// The picture a phone shows under a review link: the business, five stars and
// "How did we do?". Linked as the preview image by /review.

import { ImageResponse } from "next/og";
import { NextRequest } from "next/server";
import { loadReviewCardOrg } from "@/lib/review-card-server";
import { googleReviewLink } from "@/lib/review-link";

export const dynamic = "force-dynamic";

/** The logo inlined, or null. Only our own storage is fetched (the address is
 *  owner-editable), and only the formats the renderer can draw. */
async function logoData(url: string | null): Promise<string | null> {
  const storage = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/`;
  if (!url || !url.startsWith(storage)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const type = (res.headers.get("content-type") || "").split(";")[0];
    if (!res.ok || !/^image\/(png|jpeg)$/.test(type)) return null;
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > 4_000_000) return null;
    return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const org = await loadReviewCardOrg(req.nextUrl.searchParams.get("org"));
  if (!org) return new Response("Not found", { status: 404 });
  const name = (org.name || "Our team").slice(0, 40);
  const logo = await logoData(org.logo_url);
  const action = googleReviewLink(org.google_review_url) ? "Tap to review us on Google" : "Tap to leave a review";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "#0b0b12", color: "#ffffff" }}>
        {logo ? (
          <div style={{ display: "flex", background: "#ffffff", borderRadius: 30, padding: 10 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logo} alt="" width={140} height={140} style={{ objectFit: "contain" }} />
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 160, height: 160, borderRadius: 34, background: "#2E75B6", fontSize: 92 }}>
            {name[0].toUpperCase()}
          </div>
        )}
        <div style={{ display: "flex", marginTop: 22, fontSize: 44, color: "#7fb6ff" }}>{name}</div>
        <div style={{ display: "flex", marginTop: 6, fontSize: 70 }}>How did we do?</div>
        <div style={{ display: "flex", marginTop: 14 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <svg key={i} width="68" height="68" viewBox="0 0 24 24">
              <path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1z" fill="#f5b400" />
            </svg>
          ))}
        </div>
        <div style={{ display: "flex", marginTop: 26, padding: "16px 44px", borderRadius: 99, background: "#f5b400", color: "#1c1409", fontSize: 36 }}>
          {action}
        </div>
      </div>
    ),
    { width: 1200, height: 630, headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
