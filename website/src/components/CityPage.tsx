import Link from "next/link";
import { SITE, WORK_ORDER, CITY_PAGES, SEASON } from "@/lib/site";
import { Kicker, CtaBand } from "@/components/blocks";
import ServiceIndex from "@/components/ServiceIndex";

type City = (typeof CITY_PAGES)[number];

/** Shared template for the per-city service-area pages. */
export default function CityPage({ data }: { data: City }) {
  // Local structured data: this page's town as the service area.
  const cityLd = {
    "@context": "https://schema.org",
    "@type": "Service",
    serviceType: "Handyman service",
    name: `Handyman in ${data.city}, KS`,
    url: `${SITE.domain}/${data.slug}`,
    provider: {
      "@type": "HomeAndConstructionBusiness",
      name: SITE.name,
      telephone: "+13164007414",
      url: SITE.domain,
    },
    areaServed: { "@type": "City", name: `${data.city}, KS` },
  };

  return (
    <main>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(cityLd) }}
      />
      <section className="band">
        <div className="container" style={{ padding: "56px 24px 48px" }}>
          <Kicker>Service area · {data.county ?? SITE.county}</Kicker>
          <h1 className="h1">Handyman in {data.city}, KS</h1>
          <p className="lead" style={{ maxWidth: "52ch" }}>{data.intro}</p>
          <div className="btn-row" style={{ marginTop: 30 }}>
            <a href={WORK_ORDER.url} target="_blank" rel="noopener" className="btn btn-red">Request a quote</a>
            <a href={SITE.phoneHref} className="btn btn-outline">Call {SITE.phone}</a>
          </div>
        </div>
      </section>

      <section className="band">
        <div className="container section two-col">
          <div>
            <h2 className="h2" style={{ fontSize: 30 }}>Work we do in {data.city}</h2>
            {data.body.map((p) => (
              <p key={p.slice(0, 24)} style={{ fontSize: 17, lineHeight: 1.6, color: "var(--muted)", margin: "18px 0 0" }}>
                {p}
              </p>
            ))}
            <ul className="checklist" style={{ gridTemplateColumns: "1fr", marginTop: 24 }}>
              {data.jobs.map((j) => (
                <li key={j}><i />{j}</li>
              ))}
            </ul>
            <p style={{ marginTop: 22, fontSize: 15.5, color: "var(--dim)" }}>
              Full list on the <Link href="/services">services page</Link> — and
              if your job is not on any list, ask anyway.
            </p>
          </div>
          <div>
            <div className="rate-slab" style={{ marginBottom: 24 }}>
              <div className="num">
                <b>Free</b>
                <span>estimates</span>
              </div>
              <div className="min">Quoted before work starts</div>
            </div>
            <div className="card">
              <h3 className="h3" style={{ fontSize: 18 }}>Hours</h3>
              <p style={{ fontSize: 15.5, lineHeight: 1.8, color: "var(--muted)", margin: 0 }}>
                {SITE.hours.map((r) => (
                  <span key={r.d} style={{ display: "block" }}>{r.d} — {r.h}</span>
                ))}
              </p>
              <p style={{ fontSize: 15, color: "var(--dim)", margin: "14px 0 0" }}>
                Based in Wichita · serving {SITE.areaLine}.
              </p>
              <p style={{ fontSize: 15, color: "var(--dim)", margin: "8px 0 0" }}>
                Next-day service available for small jobs.
              </p>
            </div>
            <div className="card" style={{ marginTop: 24 }}>
              <h3 className="h3" style={{ fontSize: 18 }}>{SEASON.kicker.replace("Wichita", data.city)}</h3>
              <ul className="checklist" style={{ gridTemplateColumns: "1fr", marginTop: 12 }}>
                {SEASON.items.slice(0, 4).map((it) => (
                  <li key={it.h}><i />{it.h}</li>
                ))}
              </ul>
              <p style={{ fontSize: 15, margin: "14px 0 0" }}>
                <Link href={SEASON.path} className="golink">{SEASON.linkLabel} →</Link>
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="band band-alt">
        <div className="container section">
          <ServiceIndex city={data.city} />
        </div>
      </section>

      <CtaBand num="02" title={`Got a ${data.city} job for us?`} />
    </main>
  );
}
