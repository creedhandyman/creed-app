import type { Metadata } from "next";
import { withOg } from "@/lib/meta";
import { SITE, PRICE_POINTS, SPECIAL } from "@/lib/site";
import { PageHero, CtaBand } from "@/components/blocks";

export const metadata: Metadata = withOg({
  title: "Handyman pricing in Wichita — free estimates",
  description: `Free estimates, and the price before any work starts. No trip charges inside Wichita, materials at cost, cleanup included. The quote is the invoice.`,
  alternates: { canonical: "/pricing" },
});

export default function PricingPage() {
  return (
    <main>
      <PageHero
        kicker="Pricing"
        title="The price comes first."
        lead="You get an estimate before work starts, and the price on the invoice is the price we agreed on. That is the whole pricing page — the rest is detail."
      />

      <section className="band">
        <div className="container section price-grid">
          <div>
            <div className="rate-slab">
              <div className="num">
                <b>Free</b>
                <span>estimates</span>
              </div>
              <div className="min">Price agreed before work starts</div>
            </div>
            <div className="special">
              <span className="k">Special</span>
              <div className="num"><b>{SPECIAL.price}</b><span>{SPECIAL.title}</span></div>
              <p>{SPECIAL.note}</p>
            </div>
            <p style={{ marginTop: 20, fontSize: 15.5, lineHeight: 1.55, color: "var(--dim)" }}>
              Got a list of small fixes? Bundle them into one visit and get
              more done in a single trip.
            </p>
          </div>
          <div className="pointlist">
            {PRICE_POINTS.map((pt) => (
              <div className="point" key={pt.h}>
                <i />
                <div>
                  <b>{pt.h}</b>
                  <p>{pt.p}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="band band-alt">
        <div className="container section">
          <h2 className="h2" style={{ fontSize: 32 }}>How a job goes</h2>
          <div className="steps" style={{ marginTop: 28 }}>
            <div className="step">
              <span className="n">STEP 01</span>
              <b>Send it</b>
              <p>Call, or send photos and a few details through the quote form. Photos get you a number fastest.</p>
            </div>
            <div className="step">
              <span className="n">STEP 02</span>
              <b>Get the number</b>
              <p>You get the estimate before work starts. If something changes mid-job, you hear about it before it costs anything.</p>
            </div>
            <div className="step">
              <span className="n">STEP 03</span>
              <b>Done and clean</b>
              <p>Work done, mess gone, old material hauled off. Pay by card or check — every invoice carries an online payment link.</p>
            </div>
          </div>
          <p style={{ marginTop: 28, fontSize: 16, color: "var(--dim)", maxWidth: "70ch" }}>
            What we don&rsquo;t do: jobs that legally need a specialty contractor
            — full repipes, panel upgrades, roofing tear-offs. If your job is
            one of those, we tell you up front and point you to the right trade
            instead of billing hours at it.
          </p>
        </div>
      </section>

      <CtaBand num="02" />
    </main>
  );
}
