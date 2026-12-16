import type { Metadata } from "next";
import Link from "next/link";
import { withOg } from "@/lib/meta";
import { SITE, SEASON, SERVICES, WORK_ORDER } from "@/lib/site";
import { PageHero, CtaBand } from "@/components/blocks";

// The seasonal page. The URL stays the same all year; the words come from
// SEASON in lib/site.ts and change each season (see website/SEASONAL.md).
export const metadata: Metadata = withOg({
  title: SEASON.title,
  description: SEASON.description,
  alternates: { canonical: SEASON.path },
});

export default function SeasonalPage() {
  return (
    <main>
      <PageHero kicker={SEASON.kicker} title={SEASON.headline} lead={SEASON.intro}>
        <div className="btn-row" style={{ marginTop: 30 }}>
          <a href={WORK_ORDER.url} target="_blank" rel="noopener" className="btn btn-red">Get a free estimate</a>
          <a href={SITE.smsHref} className="btn btn-outline">Text a photo</a>
        </div>
      </PageHero>

      <section className="band">
        <div className="container section">
          <h2 className="h2" style={{ fontSize: 30, marginBottom: 8 }}>What we take care of</h2>
          <p className="sub" style={{ marginBottom: 24 }}>
            Across {SITE.areaLine}. Next-day service is available for small jobs.
          </p>
          <div className="svc-grid">
            {SEASON.items.map((it) => {
              const svc = SERVICES.find((s) => s.slug === it.slug);
              return (
                <Link href={`/services/${it.slug}`} className="svc" key={it.h}>
                  <h3 className="h3">{it.h}</h3>
                  <p>{it.p}</p>
                  {svc ? <span className="svc-more">{svc.name} →</span> : null}
                </Link>
              );
            })}
          </div>
        </div>
      </section>

      <section className="band band-alt">
        <div className="container section two-col">
          <div>
            <h2 className="h2" style={{ fontSize: 30 }}>Do-it-yourself tips</h2>
            <p style={{ fontSize: 17, lineHeight: 1.6, color: "var(--muted)", margin: "14px 0 20px" }}>
              A few free habits that save a lot of trouble this time of year.
            </p>
            <ul className="checklist" style={{ gridTemplateColumns: "1fr" }}>
              {SEASON.tips.map((t) => <li key={t}><i />{t}</li>)}
            </ul>
          </div>
          <div className="faq">
            {SEASON.faq.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </div>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "FAQPage",
              mainEntity: SEASON.faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
            }),
          }}
        />
      </section>

      <CtaBand num="02" title="Get on the list before the next freeze." />
    </main>
  );
}
