import type { Metadata } from "next";
import { withOg } from "@/lib/meta";
import { SITE, CITY_PAGES } from "@/lib/site";
import CityPage from "@/components/CityPage";

const data = CITY_PAGES.find((c) => c.slug === "handyman-goddard-ks")!;

export const metadata: Metadata = withOg({
  title: "Handyman in Goddard, KS",
  description: `Creed Handyman serves Goddard with mounting, assembly, fixture upgrades, drywall, and full handyman work. Free estimates, quoted before the work starts. Call ${SITE.phone}.`,
  alternates: { canonical: "/handyman-goddard-ks" },
});

export default function GoddardPage() {
  return <CityPage data={data} />;
}
