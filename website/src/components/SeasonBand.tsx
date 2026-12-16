import Link from "next/link";
import { SEASON } from "@/lib/site";
import { SecLabel } from "@/components/blocks";

/** Homepage band for the current season. Words live in SEASON (lib/site.ts). */
export default function SeasonBand() {
  return (
    <section className="band band-alt" id="seasonal">
      <div className="container section">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "baseline", justifyContent: "space-between", marginBottom: 28 }}>
          <div>
            <SecLabel>{SEASON.kicker}</SecLabel>
            <h2 className="h2" style={{ marginBottom: 10 }}>{SEASON.headline}</h2>
            <p className="sub" style={{ margin: 0, maxWidth: "62ch" }}>{SEASON.intro}</p>
          </div>
          <Link href={SEASON.path} className="golink">See the {SEASON.linkLabel.toLowerCase()} →</Link>
        </div>
        <div className="svc-grid svc-grid-4">
          {SEASON.items.slice(0, 4).map((it) => (
            <Link href={SEASON.path} className="svc" key={it.h}>
              <h3 className="h3">{it.h}</h3>
              <p>{it.p}</p>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
