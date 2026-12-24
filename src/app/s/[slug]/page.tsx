"use client";
import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { db } from "@/lib/supabase";
import type { Organization, Review } from "@/lib/types";
import WorkOrderForm from "@/components/WorkOrderForm";
import { Icon } from "@/components/Icon";
import { readableOnDark } from "@/lib/brand";
import PublicLoadError from "@/components/PublicLoadError";
import PublicLoading from "@/components/PublicLoading";

interface SiteContent {
  headline: string;
  subheadline: string;
  services: string[];
  whyUs: string[];
  cta: string;
  about: string;
}
interface GalleryPhoto { url: string; caption: string; }
interface SiteTheme {
  primaryColor: string;
  showGallery: boolean;
  showReviews: boolean;
  showAbout: boolean;
  showServices: boolean;
  showWhyUs: boolean;
}
const DEFAULT_THEME: SiteTheme = { primaryColor: "#2E75B6", showGallery: true, showReviews: true, showAbout: true, showServices: true, showWhyUs: true };

export default function SlugSitePage() {
  const { slug } = useParams<{ slug: string }>();

  const [org, setOrg] = useState<Organization | null>(null);
  const [content, setContent] = useState<SiteContent | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [gallery, setGallery] = useState<GalleryPhoto[]>([]);
  const [theme, setTheme] = useState<SiteTheme>(DEFAULT_THEME);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (!slug) { setLoading(false); return; }
    db.get<Organization>("org_public", { site_slug: slug }, { strict: true }).then(async (orgs) => {
      if (!orgs.length) { setLoading(false); return; }
      const o = orgs[0];
      setOrg(o);
      try { if (o.site_content) setContent(JSON.parse(o.site_content)); } catch { /* */ }
      try { if (o.gallery_photos) setGallery(JSON.parse(o.gallery_photos)); } catch { /* */ }
      try { if (o.site_theme) setTheme({ ...DEFAULT_THEME, ...JSON.parse(o.site_theme) }); } catch { /* */ }
      const revs = await db.get<Review>("reviews", { org_id: o.id });
      setReviews(revs.filter((r) => r.rating >= 4).slice(0, 6));
      setLoading(false);
    }).catch(() => { setLoadFailed(true); setLoading(false); });
  }, [slug]);

  if (loading) return <PublicLoading />;
  if (loadFailed) return <PublicLoadError />;
  if (!org || !content) {
    return (
      <div className="pub" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🔗</div>
          <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: "#ff7a7a", textTransform: "uppercase" }}>Page Not Found</h1>
        </div>
      </div>
    );
  }

  const pc = theme.primaryColor;

  return (
    <div className="pub" style={{ padding: 0 }}>
      {/* Lightbox */}
      {lightbox !== null && gallery[lightbox] && (
        <div onClick={() => setLightbox(null)} style={{
          position: "fixed", inset: 0, zIndex: 999, background: "rgba(0,0,0,.9)",
          display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
        }}>
          <img src={gallery[lightbox].url} alt="" style={{ maxWidth: "90vw", maxHeight: "85vh", borderRadius: 8 }} />
          {gallery[lightbox].caption && (
            <div style={{ position: "absolute", bottom: 32, color: "#fff", fontSize: 16, textAlign: "center" }}>
              {gallery[lightbox].caption}
            </div>
          )}
          {lightbox > 0 && (
            <button onClick={(e) => { e.stopPropagation(); setLightbox(lightbox - 1); }}
              style={{ position: "absolute", left: 16, top: "50%", transform: "translateY(-50%)", background: "rgba(0,0,0,.6)", color: "#fff", border: "none", borderRadius: "50%", width: 44, height: 44, fontSize: 22, cursor: "pointer" }} aria-label="Previous photo">‹</button>
          )}
          {lightbox < gallery.length - 1 && (
            <button onClick={(e) => { e.stopPropagation(); setLightbox(lightbox + 1); }}
              style={{ position: "absolute", right: 16, top: "50%", transform: "translateY(-50%)", background: "rgba(0,0,0,.6)", color: "#fff", border: "none", borderRadius: "50%", width: 44, height: 44, fontSize: 22, cursor: "pointer" }} aria-label="Next photo">›</button>
          )}
        </div>
      )}

      {/* Hero */}
      <div style={{ background: "linear-gradient(135deg, #0d1530 0%, #0a0a0f 50%, #0d1020 100%)", padding: "60px 20px 50px", textAlign: "center" }}>
        {org.logo_url && (
          <img src={org.logo_url} alt="" style={{ height: 70, display: "block", margin: "0 auto 16px" }}
            onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
        )}
        <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 36, color: pc, textTransform: "uppercase", letterSpacing: ".04em", marginBottom: 8 }}>
          {org.name}
        </h1>
        <p style={{ fontSize: 22, color: "#fff", maxWidth: 600, margin: "0 auto 12px", fontFamily: "Source Sans 3, sans-serif" }}>{content.headline}</p>
        <p style={{ fontSize: 16, color: "#888", maxWidth: 500, margin: "0 auto 24px" }}>{content.subheadline}</p>
        <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
          {org.phone && (
            <a href={`tel:${org.phone}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "12px 28px", borderRadius: 12, fontSize: 17, fontFamily: "Oswald, sans-serif", textTransform: "uppercase", letterSpacing: ".04em", background: pc, color: "#fff", textDecoration: "none", boxShadow: `0 0 26px -6px ${pc}` }}>
              <Icon name="phone" size={18} color="#fff" /> Call Now
            </a>
          )}
          {org.booking_enabled === true && slug && (
            <a href={`/book/${slug}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "12px 28px", borderRadius: 12, fontSize: 17, fontFamily: "Oswald, sans-serif", textTransform: "uppercase", letterSpacing: ".04em", background: "transparent", color: readableOnDark(pc), textDecoration: "none", border: `1px solid ${pc}` }}>
              <Icon name="schedule" size={18} color={pc} /> Book Online
            </a>
          )}
          <a href={`/review?org=${org.id}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "12px 28px", borderRadius: 12, fontSize: 17, fontFamily: "Oswald, sans-serif", textTransform: "uppercase", letterSpacing: ".04em", background: "transparent", color: readableOnDark(pc), textDecoration: "none", border: `1px solid ${pc}` }}>
            <Icon name="star" size={18} color={pc} /> Leave a Review
          </a>
        </div>
      </div>

      <div style={{ maxWidth: 800, margin: "0 auto", padding: "0 20px" }}>
        {/* Services */}
        {theme.showServices && (
          <div style={{ padding: "40px 0" }}>
            <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", textAlign: "center", marginBottom: 24 }}>Our Services</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
              {content.services.map((s, i) => (
                <div key={i} style={{ background: "#12121a", border: "1px solid #1e1e2e", borderRadius: 10, padding: "16px", textAlign: "center", fontSize: 16 }}>{s}</div>
              ))}
            </div>
          </div>
        )}

        {/* Why Us */}
        {theme.showWhyUs && (
          <div style={{ padding: "30px 0", borderTop: "1px solid #1e1e2e" }}>
            <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", textAlign: "center", marginBottom: 24 }}>{content.cta || "Why Choose Us"}</h2>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              {content.whyUs.map((w, i) => (
                <div key={i} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 15 }}>
                  <span style={{ color: "#00cc66", fontSize: 18, flexShrink: 0 }}>✓</span>
                  <span>{w}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* About */}
        {theme.showAbout && content.about && (
          <div style={{ padding: "30px 0", borderTop: "1px solid #1e1e2e", textAlign: "center" }}>
            <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", marginBottom: 12 }}>About Us</h2>
            <p style={{ fontSize: 16, color: "#aaa", maxWidth: 600, margin: "0 auto", lineHeight: 1.6 }}>{content.about}</p>
          </div>
        )}

        {/* Gallery */}
        {theme.showGallery && gallery.length > 0 && (
          <div style={{ padding: "30px 0", borderTop: "1px solid #1e1e2e" }}>
            <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", textAlign: "center", marginBottom: 24 }}>Our Work</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
              {gallery.map((p, i) => (
                <div key={i} onClick={() => setLightbox(i)} style={{ cursor: "pointer", position: "relative", overflow: "hidden", borderRadius: 10, border: "1px solid #1e1e2e" }}>
                  <img src={p.url} alt={p.caption || ""} style={{ width: "100%", aspectRatio: "1", objectFit: "cover", display: "block", transition: "transform .2s" }}
                    onMouseEnter={(e) => (e.currentTarget.style.transform = "scale(1.05)")}
                    onMouseLeave={(e) => (e.currentTarget.style.transform = "scale(1)")} />
                  {p.caption && (
                    <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, padding: "16px 8px 6px", background: "linear-gradient(transparent, rgba(0,0,0,.8))", fontSize: 14, color: "#ddd", textAlign: "center" }}>
                      {p.caption}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Reviews */}
        {theme.showReviews && reviews.length > 0 && (
          <div style={{ padding: "30px 0", borderTop: "1px solid #1e1e2e" }}>
            <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", textAlign: "center", marginBottom: 24 }}>What Our Clients Say</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
              {reviews.map((r) => (
                <div key={r.id} style={{ background: "#12121a", border: "1px solid #1e1e2e", borderRadius: 10, padding: 16 }}>
                  <div style={{ color: "#ffcc00", fontSize: 16, marginBottom: 6 }}>{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</div>
                  <p style={{ fontSize: 14, color: "#aaa", fontStyle: "italic", marginBottom: 6 }}>&ldquo;{r.review_text?.slice(0, 120)}{r.review_text?.length > 120 ? "..." : ""}&rdquo;</p>
                  <div style={{ fontSize: 14, color: "#8f8f9e" }}>— {r.client_name}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Work Order Form */}
        <WorkOrderForm slug={org.site_slug || slug} primaryColor={pc} />

        {/* Contact */}
        <div style={{ padding: "40px 0", borderTop: "1px solid #1e1e2e", textAlign: "center" }}>
          <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", marginBottom: 16 }}>Get in Touch</h2>
          <div style={{ display: "inline-flex", flexDirection: "column", gap: 9, fontSize: 15, color: "#cfd2da" }}>
            {org.phone && <a href={`tel:${org.phone}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 44, color: "#cfd2da", textDecoration: "none" }}><Icon name="phone" size={15} color={pc} /> {org.phone}</a>}
            {org.email && <a href={`mailto:${org.email}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 44, color: "#cfd2da", textDecoration: "none" }}><Icon name="mail" size={15} color={pc} /> {org.email}</a>}
            {org.address && <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Icon name="pin" size={15} color={pc} /> {org.address}</div>}
            {org.license_num && <div style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "#8a8a99" }}><Icon name="safety" size={15} color={pc} /> License #{org.license_num}</div>}
          </div>
        </div>

        <div style={{ padding: "16px 0", borderTop: "1px solid #1e1e2e", textAlign: "center", fontSize: 13, color: "#8f8f9e" }}>
          Powered by Creed HM
        </div>
      </div>
    </div>
  );
}
