import type { Metadata } from "next";
import { withOg } from "@/lib/meta";
import { SITE, CITY_PAGES } from "@/lib/site";
import CityPage from "@/components/CityPage";

const data = CITY_PAGES.find((c) => c.slug === "handyman-haysville-ks")!;

export const metadata: Metadata = withOg({
  title: "Handyman in Haysville, KS",
  description: `Creed Handyman serves Haysville with plumbing, drywall, flooring, deck, and door work. Free estimates, quoted before the work starts. Call ${SITE.phone}.`,
  alternates: { canonical: "/handyman-haysville-ks" },
});

export default function HaysvillePage() {
  return <CityPage data={data} />;
}
