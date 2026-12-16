import type { Metadata } from "next";
import { SITE } from "@/lib/site";

/**
 * Page metadata with its own social preview. Without this, every page
 * shared on Facebook or by text showed the root layout's one generic
 * title and blurb (Next does not copy a page's title into og:title).
 */
export function withOg(m: {
  title: string;
  description: string;
  alternates: { canonical: string };
  image?: string;
}): Metadata {
  const { image, ...rest } = m;
  return {
    ...rest,
    openGraph: {
      type: "website",
      siteName: SITE.name,
      locale: "en_US",
      title: `${m.title} | ${SITE.name}`,
      description: m.description,
      url: m.alternates.canonical,
      images: [image ?? "/assets/bernard-truck.jpg"],
    },
  };
}
