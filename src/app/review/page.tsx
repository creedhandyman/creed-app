// The review card a customer opens from a text or email. The form itself is
// ReviewForm.tsx; this server wrapper only adds the link preview, so the
// message shows a card with the business on it instead of a bare address.

import type { Metadata } from "next";
import { loadReviewCardOrg } from "@/lib/review-card-server";
import { siteOrigin } from "@/lib/site-url";
import ReviewForm from "./ReviewForm";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ org?: string }> }): Promise<Metadata> {
  const { org: orgId } = await searchParams;
  const org = await loadReviewCardOrg(orgId);
  if (!org) return { title: "Leave a review" };
  const title = `How did ${org.name || "we"} do?`;
  const description = "Tap to leave a quick review. It takes less than a minute.";
  const image = { url: `${siteOrigin()}/review/card?org=${orgId}`, width: 1200, height: 630 };
  return {
    title,
    description,
    openGraph: { title, description, type: "website", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image.url] },
  };
}

export default function ReviewPage() {
  return <ReviewForm />;
}
