import type { MetadataRoute } from "next";
import { SITE, SERVICES, CITY_PAGES, SEASON } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const pages = [
    "",
    "/services",
    ...SERVICES.map((s) => `/services/${s.slug}`),
    SEASON.path,
    "/gallery",
    "/pricing",
    "/property-managers",
    "/about",
    "/guarantee",
    "/churches",
    "/contact",
    "/privacy",
    "/sms-terms",
    ...CITY_PAGES.map((c) => `/${c.slug}`),
  ];
  return pages.map((p) => ({
    url: `${SITE.domain}${p}`,
    lastModified: new Date(),
    changeFrequency: "monthly",
    priority: p === "" ? 1 : 0.7,
  }));
}
