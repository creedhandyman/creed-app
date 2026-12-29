"use client";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import PublicLoadError from "@/components/PublicLoadError";
import PublicLoading from "@/components/PublicLoading";

/**
 * Customer-facing inspection report (/inspection?job=<id>&t=<token>).
 * Read-only: findings first (worst first), then every area, with each photo
 * shown as a thumbnail that opens full size. Token-gated server-side
 * (/api/public/inspection); the quote link is a different page.
 */
interface Item { name: string; condition?: string; comment?: string; notes?: string; photos?: string[] }
interface Area { name: string; sqft?: number; width?: number; length?: number; items?: Item[] }
interface Data {
  inspection: { type?: string; rooms?: Area[]; inspected_at?: string; inspected_by?: string };
  job: { property?: string; client?: string; date?: string };
  org: { name?: string; logo_url?: string; phone?: string; email?: string } | null;
}

const TYPE_LABEL: Record<string, string> = {
  "move-out": "Move-Out / Vacant Turn", "move-in": "Move-In Condition", flooring: "Flooring Survey",
  painting: "Painting Survey", yard: "Yard / Grounds", fence: "Fence Inspection", initial: "Initial Walkthrough",
};

function InspectionContent() {
  const params = useSearchParams();
  const jobId = params.get("job");
  const token = params.get("t");
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // Lightbox: the photo list being viewed + position.
  const [view, setView] = useState<{ urls: string[]; i: number; title: string } | null>(null);

  useEffect(() => {
    if (!jobId || !token) { setLoading(false); return; }
    fetch(`/api/public/inspection?id=${encodeURIComponent(jobId)}&t=${encodeURIComponent(token)}`)
      .then((r) => {
        if (r.ok) return r.json();
        if (r.status === 404 || r.status === 400) return null;
        throw new Error("load failed");
      })
      .then((d) => { setData(d as Data | null); setLoading(false); })
      .catch(() => { setFailed(true); setLoading(false); });
  }, [jobId, token]);

  const step = useCallback((d: number) => {
    setView((v) => (v ? { ...v, i: (v.i + d + v.urls.length) % v.urls.length } : v));
  }, []);
  useEffect(() => {
    if (!view) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setView(null);
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, step]);

  if (loading) return <PublicLoading />;
  if (failed) return <PublicLoadError />;
  if (!data) {
    return (
      <div className="pub" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center", maxWidth: 340 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🔍</div>
          <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: "#ff7a7a", textTransform: "uppercase" }}>Report Not Found</h1>
          <p style={{ color: "#8a8a99", fontSize: 15, marginTop: 8 }}>This link may be incomplete or expired. Ask us to send it again.</p>
        </div>
      </div>
    );
  }

  const { inspection: insp, job, org } = data;
  const isFence = insp.type === "fence";
  const COND: Record<string, { c: string; l: string; rank: number }> = {
    D: { c: "#ff6b6b", l: isFence ? "Replace" : "Damaged", rank: 0 },
    P: { c: "#ffa04d", l: isFence ? "Repair" : "Poor", rank: 1 },
    F: { c: "#ffd54a", l: isFence ? "Worn" : "Fair", rank: 2 },
    S: { c: "#3ee08f", l: isFence ? "Good" : "OK", rank: 3 },
  };
  const cond = (c?: string) => COND[String(c || "S").toUpperCase()] || COND.S;
  const noteOf = (it: Item) => String(it.comment ?? it.notes ?? "").trim();
  const needsWork = (it: Item) => cond(it.condition).rank < 3 || !!noteOf(it);
  const rooms = insp.rooms || [];
  const walkedRaw = insp.inspected_at || job.date;
  const walked = walkedRaw ? new Date(String(walkedRaw).length === 10 ? walkedRaw + "T12:00:00" : walkedRaw) : null;
  const walkedText = walked && !isNaN(walked.getTime()) ? walked.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : "";
  const counts = { D: 0, P: 0, F: 0 };
  let photoTotal = 0;
  rooms.forEach((r) => (r.items || []).forEach((it) => {
    const k = String(it.condition || "S").toUpperCase() as "D" | "P" | "F" | "S";
    if (k !== "S") counts[k]++;
    photoTotal += it.photos?.length || 0;
  }));

  // Zero findings and no notes anywhere: a clean report, say so plainly.
  const clean = rooms.length > 0 && counts.D + counts.P + counts.F === 0 && !rooms.some((r) => (r.items || []).some(needsWork));
  const photoRow = (it: Item, area: string) => {
    const urls = (it.photos || []).filter((u) => typeof u === "string" && /^https?:\/\//.test(u));
    if (!urls.length) return null;
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 7 }}>
        {urls.map((u, i) => (
          <button
            key={i}
            onClick={() => setView({ urls, i, title: `${area} · ${it.name}` })}
            aria-label={`Open photo ${i + 1} of ${urls.length}, ${it.name}, full size`}
            style={{ width: 84, height: 84, padding: 0, border: "1px solid #2a2a3a", borderRadius: 9, overflow: "hidden", background: "#0d0d15", cursor: "zoom-in" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={u} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
          </button>
        ))}
      </div>
    );
  };

  const chip = (c?: string) => {
    const k = cond(c);
    return <span className="chip" style={{ background: `${k.c}22`, color: k.c, flexShrink: 0 }}>{k.l}</span>;
  };

  return (
    <div className="pub">
      <div className="pub-wrap">
        <div className="bh">
          <div className="logo">
            {org?.logo_url
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={org.logo_url} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
              : (org?.name?.[0]?.toUpperCase() || "C")}
          </div>
          <div className="nm">{org?.name || "Inspection Report"}</div>
          {org?.phone && <div className="ph"><a href={`tel:${org.phone}`} style={{ color: "inherit", display: "inline-block", padding: "10px 12px" }}>{org.phone}</a></div>}
        </div>

        <div className="card">
          <div className="lbl">Inspection Report</div>
          <div className="prop">{job.property || "Property"}</div>
          {job.client && <div className="sub">Client: {job.client}</div>}
          <div className="sub">{TYPE_LABEL[insp.type || ""] || "Property Inspection"}</div>
          {(walkedText || insp.inspected_by) && (
            <div className="sub">Inspected {walkedText}{insp.inspected_by ? ` · ${insp.inspected_by}` : ""}</div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            {([["Areas", rooms.length, "#7fb6ff"], [isFence ? "Replace" : "Damaged", counts.D, COND.D.c], [isFence ? "Repair" : "Poor", counts.P, COND.P.c], [isFence ? "Worn" : "Fair", counts.F, COND.F.c]] as [string, number, string][]).map(([l, n, c]) => (
              <div key={l} style={{ flex: 1, textAlign: "center", background: "#0d0d15", border: "1px solid #1e1e2e", borderRadius: 10, padding: "9px 2px" }}>
                <div style={{ fontFamily: "Oswald, sans-serif", fontSize: 22, fontWeight: 700, color: c, lineHeight: 1 }}>{n}</div>
                <div style={{ fontSize: 12, color: "#9a9aa8", marginTop: 4 }}>{l}</div>
              </div>
            ))}
          </div>
          {clean && (
            <div style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, background: "rgba(0,204,102,.12)", border: "1px solid rgba(0,204,102,.4)", color: "#3ee08f", fontSize: 16, fontWeight: 700 }}>
              ✅ All items passed. Nothing needs work.
            </div>
          )}
          {photoTotal > 0 && <div className="sub" style={{ marginTop: 10 }}>📷 {photoTotal} photo{photoTotal === 1 ? "" : "s"}. Tap any photo to see it full size.</div>}
        </div>

        {rooms.map((r, ri) => {
          const items = r.items || [];
          const sorted = [...items].sort((a, b) => Number(!needsWork(a)) - Number(!needsWork(b)) || cond(a.condition).rank - cond(b.condition).rank);
          const dims = isFence
            ? (r.length ? `${r.length} ft run${r.width ? ` × ${r.width} ft tall` : ""}` : "")
            : r.sqft ? `${r.width && r.length ? `${r.width}′ × ${r.length}′ · ` : ""}${r.sqft.toLocaleString()} sq ft` : "";
          return (
            <div className="card" key={ri}>
              <div className="lbl" style={{ marginBottom: 2 }}>{r.name}</div>
              {dims && <div style={{ fontSize: 13.5, color: "#7fb6ff", marginBottom: 4 }}>{dims}</div>}
              {sorted.map((it, ii) => {
                const work = needsWork(it);
                return (
                  <div key={ii} style={{ padding: "10px 0", borderTop: "1px solid #1e1e2e", opacity: work ? 1 : 0.8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div style={{ fontSize: 16, fontWeight: work ? 700 : 400, color: work ? "#f1f2f6" : "#c9ccd6" }}>{it.name}</div>
                      {chip(it.condition)}
                    </div>
                    {noteOf(it) && <div style={{ fontSize: 15, color: "#cfd2da", marginTop: 4, lineHeight: 1.45 }}>{noteOf(it)}</div>}
                    {photoRow(it, r.name)}
                  </div>
                );
              })}
            </div>
          );
        })}
        {rooms.length === 0 && <div className="card"><div className="muted">No areas were recorded.</div></div>}

        <div style={{ textAlign: "center", color: "#8f8f9e", fontSize: 13, marginTop: 16 }}>Powered by Creed HM</div>
      </div>

      {view && (
        <div
          role="dialog" aria-modal="true" aria-label="Photo"
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.94)", display: "flex", flexDirection: "column" }}
          onClick={() => setView(null)}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", color: "#e8e8f0" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ flex: 1, minWidth: 0, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {view.title}{view.urls.length > 1 ? ` · ${view.i + 1}/${view.urls.length}` : ""}
            </div>
            <a href={view.urls[view.i]} target="_blank" rel="noopener noreferrer" style={{ color: "#7fb6ff", fontSize: 14.5, padding: "10px 8px" }}>Open original</a>
            <button onClick={() => setView(null)} aria-label="Close" style={{ background: "#1e1e2e", color: "#fff", border: "none", borderRadius: 10, width: 44, fontSize: 20, cursor: "pointer" }}>✕</button>
          </div>
          <div style={{ flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", position: "relative" }}>
            {/* Full-size file, contained to the screen; the page allows pinch-zoom. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={view.urls[view.i]} alt="" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
            {view.urls.length > 1 && (["prev", "next"] as const).map((dir) => (
              <button
                key={dir}
                onClick={(e) => { e.stopPropagation(); step(dir === "next" ? 1 : -1); }}
                aria-label={dir === "next" ? "Next photo" : "Previous photo"}
                style={{ position: "absolute", top: "50%", transform: "translateY(-50%)", [dir === "next" ? "right" : "left"]: 6, width: 48, height: 64, background: "rgba(20,20,30,.7)", color: "#fff", border: "none", borderRadius: 12, fontSize: 26, cursor: "pointer" }}
              >{dir === "next" ? "›" : "‹"}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function InspectionPage() {
  return (
    <Suspense fallback={<div className="pub" />}>
      <InspectionContent />
    </Suspense>
  );
}
