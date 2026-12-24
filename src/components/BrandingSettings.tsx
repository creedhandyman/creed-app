"use client";
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { db, supabase } from "@/lib/supabase";
import { t } from "@/lib/i18n";
import { Icon } from "./Icon";
import type { Organization } from "@/lib/types";
import { DEFAULT_BRAND, isHex, normHex, shade, brandGrad, brandInk, isExtremeLuminance } from "@/lib/brand";
import { TRADE_IDS, tradeConfig, tradePatch, resolvePrimaryTrade, tradeName } from "@/lib/trades";
import { usd } from "@/lib/money";

const BRAND_PRESETS = ["#2E75B6", "#0E9F6E", "#C0392B", "#7C3AED", "#E8772E", "#0891B2", "#D6336C", "#475569", "#B45309", "#1E40AF", "#15803D", "#9D174D"];

/**
 * Branding & Business Info — logo upload + the org's name/phone/email/
 * address/license number + the public URL slug. Org-level config;
 * admin-only. Lives in Operations → Settings.
 */
export default function BrandingSettings({ part }: { part?: "business" | "brand" | "texting" } = {}) {
  // Settings groups show one slice at a time (business info / brand + public card /
  // text-messaging links); with no `part` everything renders, as before.
  const show = (p: string) => !part || part === p;
  const user = useStore((s) => s.user)!;
  const org = useStore((s) => s.org);
  const setOrg = useStore((s) => s.setOrg);
  const loadAll = useStore((s) => s.loadAll);
  const isOwner = user.role === "owner" || user.role === "manager";
  const [uploading, setUploading] = useState(false);
  // Bumps when we successfully save a new logo so the inline preview
  // refetches the URL even though Supabase served it cached before.
  const [logoBust, setLogoBust] = useState(0);
  // Slug edit — mirrors onboarding's validation so a slug picked here
  // can't conflict with one picked there.
  const [slugDraft, setSlugDraft] = useState(org?.site_slug || "");
  const [savingSlug, setSavingSlug] = useState(false);

  // Brand color picker — mirrors the org's saved color(s).
  const [brand, setBrand] = useState(org?.brand_color || DEFAULT_BRAND);
  const [brand2, setBrand2] = useState(org?.brand_color_2 || "");
  const [gradOn, setGradOn] = useState(!!org?.brand_color_2);
  useEffect(() => {
    setBrand(org?.brand_color || DEFAULT_BRAND);
    setBrand2(org?.brand_color_2 || "");
    setGradOn(!!org?.brand_color_2);
  }, [org?.brand_color, org?.brand_color_2]);

  // Keep the slug draft in sync if the org reloads from elsewhere (e.g.
  // after an onboarding edit, refresh, or another tab).
  useEffect(() => {
    setSlugDraft(org?.site_slug || "");
  }, [org?.site_slug]);

  // Public-card content — headline (tagline) + services list. Both live in
  // the org's `site_content` JSON (shared with the marketing site); the
  // /card/[slug] page reads them. Drafts resync if the org reloads.
  const [headlineDraft, setHeadlineDraft] = useState("");
  const [servicesDraft, setServicesDraft] = useState("");
  const [cardPhotoUrl, setCardPhotoUrl] = useState("");
  const [photoUploading, setPhotoUploading] = useState(false);
  // Policy links for the quote approval page's text-consent box (carriers
  // require both for business texting). Stored in site_content too.
  const [privacyUrlDraft, setPrivacyUrlDraft] = useState("");
  const [smsTermsUrlDraft, setSmsTermsUrlDraft] = useState("");
  useEffect(() => {
    let c: { headline?: string; services?: string[]; photoUrl?: string; privacyUrl?: string; smsTermsUrl?: string } = {};
    try { c = org?.site_content ? JSON.parse(org.site_content) : {}; } catch { /* */ }
    setHeadlineDraft(c.headline || "");
    setServicesDraft(Array.isArray(c.services) ? c.services.join("\n") : "");
    setCardPhotoUrl(c.photoUrl || "");
    setPrivacyUrlDraft(c.privacyUrl || "");
    setSmsTermsUrlDraft(c.smsTermsUrl || "");
  }, [org?.site_content]);

  if (!isOwner || !org) return null;

  const refreshOrg = async () => {
    const orgs = await db.get<Organization>("organizations", { id: org.id });
    if (orgs.length) setOrg(orgs[0]);
  };

  const saveBrand = async (c1: string, c2: string | null) => {
    if (!(await db.patch("organizations", org.id, { brand_color: c1, brand_color_2: c2 }))) return;
    await refreshOrg();
    useStore.getState().showToast("Brand color updated", "success");
  };

  // Changing the primary trade re-tailors the default labor rate + seeds the
  // matching per-trade rate (without clobbering rates set by hand) and shifts
  // the materials/checklist/units defaults. Resolved everywhere via
  // resolvePrimaryTrade(org.primary_trade), so legacy orgs read as handyman.
  const savePrimaryTrade = async (id: string) => {
    if (!(await db.patch("organizations", org.id, tradePatch(id, org.trade_rates)))) return;
    await refreshOrg();
    useStore.getState().showToast(`Primary trade set to ${tradeName(id)}`, "success");
  };

  // Merge a patch into the org's site_content JSON without clobbering the
  // marketing-site fields (whyUs / about / cta / etc.) that live alongside.
  // Resolves false when the write failed (db.patch already toasted it), so
  // callers skip their success toast.
  const saveCardContent = async (patch: { headline?: string; services?: string[]; photoUrl?: string | null; privacyUrl?: string; smsTermsUrl?: string }): Promise<boolean> => {
    let current: Record<string, unknown> = {};
    try { current = org.site_content ? JSON.parse(org.site_content) : {}; } catch { /* */ }
    if (!(await db.patch("organizations", org.id, { site_content: JSON.stringify({ ...current, ...patch }) }))) return false;
    await refreshOrg();
    return true;
  };

  const normalizeSlug = (raw: string) =>
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");

  const saveSlug = async () => {
    const normalized = normalizeSlug(slugDraft);
    if (normalized === (org.site_slug || "")) {
      // No change — but if the user typed garbage that normalized to the
      // same value, reflect that back so they see what actually saved.
      setSlugDraft(normalized);
      return;
    }
    if (!normalized) {
      useStore.getState().showToast("Pick a URL slug", "error");
      setSlugDraft(org.site_slug || "");
      return;
    }
    if (normalized.length < 3 || normalized.length > 32) {
      useStore.getState().showToast("Slug must be 3–32 characters", "error");
      setSlugDraft(org.site_slug || "");
      return;
    }
    setSavingSlug(true);
    try {
      // Uniqueness check — any other org claiming this slug blocks the save.
      const existing = await db.get<Organization>("org_public", { site_slug: normalized });
      const taken = existing.some((o) => o.id !== org.id);
      if (taken) {
        useStore.getState().showToast("That slug is taken, try another", "error");
        setSlugDraft(org.site_slug || "");
        return;
      }
      if (!(await db.patch("organizations", org.id, { site_slug: normalized }))) return;
      setSlugDraft(normalized);
      await refreshOrg();
      useStore.getState().showToast("Public URL updated", "success");
    } finally {
      setSavingSlug(false);
    }
  };

  const onLogoFile = async (file: File) => {
    if (!file) return;
    setUploading(true);
    try {
      const ext = (file.name.split(".").pop() || "png").toLowerCase();
      // Timestamp the filename so every upload is a unique URL — avoids the
      // browser-cache "I uploaded a new logo but I still see the old one"
      // problem that comes with overwriting the same path.
      const path = `logos/${org.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error } = await supabase.storage
        .from("receipts")
        .upload(path, file, { upsert: false, contentType: file.type || undefined });
      if (error) {
        console.error("[Branding] logo upload failed", error);
        useStore.getState().showToast(t("brand.uploadFailed"), "error");
        return;
      }
      const { data: urlData } = supabase.storage.from("receipts").getPublicUrl(path);
      if (!(await db.patch("organizations", org.id, { logo_url: urlData.publicUrl }))) return;
      await loadAll();
      await refreshOrg();
      setLogoBust(Date.now());
      useStore.getState().showToast("Logo updated", "success");
    } catch (err) {
      console.error("[Branding] logo upload error", err);
      useStore.getState().showToast(t("brand.uploadFailed"), "error");
    } finally {
      setUploading(false);
    }
  };

  // Optional card photo — uploaded to the same public `receipts` bucket as the
  // logo, but stored in site_content.photoUrl (no schema change). Removing it
  // is a saveCardContent({ photoUrl: null }).
  const onCardPhotoFile = async (file: File) => {
    if (!file) return;
    setPhotoUploading(true);
    try {
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
      const path = `card/${org.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error } = await supabase.storage
        .from("receipts")
        .upload(path, file, { upsert: false, contentType: file.type || undefined });
      if (error) {
        console.error("[Branding] card photo upload failed", error);
        useStore.getState().showToast(t("brand.uploadFailed"), "error");
        return;
      }
      const { data: urlData } = supabase.storage.from("receipts").getPublicUrl(path);
      if (!(await saveCardContent({ photoUrl: urlData.publicUrl }))) return;
      useStore.getState().showToast("Card photo updated", "success");
    } catch (err) {
      console.error("[Branding] card photo upload error", err);
      useStore.getState().showToast(t("brand.uploadFailed"), "error");
    } finally {
      setPhotoUploading(false);
    }
  };

  // Cache-bust the inline preview so re-uploads show immediately.
  const previewSrc = org?.logo_url
    ? org.logo_url + (logoBust ? (org.logo_url.includes("?") ? "&" : "?") + "v=" + logoBust : "")
    : "/CREED_LOGO.png";

  return (
    <>
      {/* Logo — clicking the label opens the file picker (most reliable
          cross-browser pattern, including iOS Safari where programmatic
          .click() on a display:none input is flaky). */}
      {show("business") && (
      <div className="cd mb" style={{ textAlign: "center", padding: 18 }}>
        <img
          src={previewSrc}
          alt="Logo"
          style={{
            height: 64,
            maxWidth: "100%",
            display: "block",
            margin: "0 auto 10px",
            borderRadius: 8,
            objectFit: "contain",
          }}
          onError={(e) => ((e.target as HTMLImageElement).src = "/CREED_LOGO.png")}
        />
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "7px 16px",
            fontFamily: "Oswald, sans-serif",
            fontSize: 14,
            textTransform: "uppercase",
            letterSpacing: ".06em",
            border: "1px solid var(--color-border-dark)",
            borderRadius: 10,
            cursor: uploading ? "not-allowed" : "pointer",
            color: uploading ? "#888" : "var(--color-primary)",
            background: "transparent",
            opacity: uploading ? 0.6 : 1,
            transition: "all 200ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <Icon name="camera" size={14} />
          {uploading ? "Uploading…" : org?.logo_url ? "Change Logo" : "Upload Logo"}
          <input
            type="file"
            accept="image/png, image/jpeg, image/webp, image/svg+xml"
            disabled={uploading}
            // Position off-screen instead of display:none so iOS Safari can
            // open the picker reliably when the label is tapped.
            style={{
              position: "absolute",
              width: 1,
              height: 1,
              opacity: 0,
              overflow: "hidden",
              clipPath: "inset(50%)",
              pointerEvents: "none",
            }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onLogoFile(file);
              e.target.value = "";
            }}
          />
        </label>
        {org?.logo_url && (
          <button
            onClick={async () => {
              if (!await useStore.getState().showConfirm("Remove Logo", "Remove the logo? PDFs will fall back to the org name only."))
                return;
              if (!(await db.patch("organizations", org.id, { logo_url: null }))) return;
              await loadAll();
              await refreshOrg();
              setLogoBust(Date.now());
              useStore.getState().showToast("Logo removed", "success");
            }}
            style={{
              background: "none",
              color: "var(--color-accent-red)",
              fontSize: 13,
              padding: "6px 12px",
              marginLeft: 6,
              fontFamily: "Oswald, sans-serif",
              textTransform: "uppercase",
              letterSpacing: ".06em",
            }}
          >
            Remove
          </button>
        )}
        <div className="dim" style={{ fontSize: 12, marginTop: 8 }}>
          PNG, JPG, WEBP, or SVG · square or wide images work best
        </div>
      </div>
      )}

      {/* Brand color — threads through app accents, the card, and PDFs */}
      {show("brand") && (
      <div className="cd mb">
        <h4 style={{ fontSize: 16, marginBottom: 4, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon name="paint" size={16} color="var(--color-primary)" /> Brand color
        </h4>
        <div className="dim" style={{ fontSize: 12.5, marginBottom: 12 }}>
          Sets your app accents, business card, and PDF highlights.
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 8, marginBottom: 12 }}>
          {BRAND_PRESETS.map((c) => {
            const on = brand.toLowerCase() === c.toLowerCase();
            return (
              <button
                key={c}
                type="button"
                aria-label={c}
                onClick={() => { setBrand(c); saveBrand(c, gradOn ? brand2 : null); }}
                style={{
                  aspectRatio: "1", borderRadius: 10, background: c, cursor: "pointer",
                  border: on ? "2px solid #fff" : "2px solid transparent",
                  boxShadow: on ? `0 0 0 2px var(--color-dark-bg), 0 0 0 4px ${c}` : "none",
                }}
              />
            );
          })}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
          <input
            type="color"
            value={isHex(brand) ? brand : DEFAULT_BRAND}
            onChange={(e) => setBrand(e.target.value.toUpperCase())}
            onBlur={() => { if (isHex(brand)) saveBrand(brand, gradOn ? brand2 : null); }}
            style={{ width: 46, height: 38, border: "none", borderRadius: 10, background: "none", cursor: "pointer", padding: 0 }}
          />
          <input
            value={brand}
            maxLength={7}
            onChange={(e) => setBrand(normHex(e.target.value))}
            onBlur={() => { if (isHex(brand)) saveBrand(brand, gradOn ? brand2 : null); else setBrand(org.brand_color || DEFAULT_BRAND); }}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
            style={{ flex: 1, fontFamily: "monospace", textTransform: "uppercase", fontSize: 14 }}
          />
        </div>

        <div className="sep row" style={{ justifyContent: "space-between" }}>
          <span style={{ fontSize: 14 }}>Gradient (two-tone)</span>
          <div
            onClick={() => {
              const next = !gradOn;
              setGradOn(next);
              const c2 = next ? (isHex(brand2) ? brand2 : shade(isHex(brand) ? brand : DEFAULT_BRAND, 40)) : null;
              if (next && c2) setBrand2(c2);
              saveBrand(brand, c2);
            }}
            style={{ width: 44, height: 24, borderRadius: 12, background: gradOn ? "var(--color-primary)" : "#ccc", position: "relative", cursor: "pointer" }}
          >
            <div style={{ width: 18, height: 18, borderRadius: 9, background: "#fff", position: "absolute", top: 3, left: gradOn ? 23 : 3, transition: "0.3s" }} />
          </div>
        </div>
        {gradOn && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
            <input
              type="color"
              value={isHex(brand2) ? brand2 : DEFAULT_BRAND}
              onChange={(e) => setBrand2(e.target.value.toUpperCase())}
              onBlur={() => { if (isHex(brand2)) saveBrand(brand, brand2); }}
              style={{ width: 46, height: 38, border: "none", borderRadius: 10, background: "none", cursor: "pointer", padding: 0 }}
            />
            <input
              value={brand2}
              maxLength={7}
              onChange={(e) => setBrand2(normHex(e.target.value))}
              onBlur={() => { if (isHex(brand2)) saveBrand(brand, brand2); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              style={{ flex: 1, fontFamily: "monospace", textTransform: "uppercase", fontSize: 14 }}
            />
          </div>
        )}

        <div style={{ height: 46, borderRadius: 11, marginTop: 12, background: brandGrad(isHex(brand) ? brand : DEFAULT_BRAND, gradOn ? brand2 : null), display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "Oswald", fontWeight: 600, fontSize: 13, letterSpacing: ".06em", textTransform: "uppercase", color: brandInk(isHex(brand) ? brand : DEFAULT_BRAND) }}>
          Your brand
        </div>

        {isHex(brand) && isExtremeLuminance(brand) && (
          <div style={{ fontSize: 12, color: "var(--color-warning)", marginTop: 8, display: "flex", alignItems: "center", gap: 6 }}>
            <Icon name="warn" size={13} color="var(--color-warning)" /> Very light or dark colors are hard to read — text auto-adjusts, but a mid-tone looks best.
          </div>
        )}
        <div className="dim" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.5 }}>
          Text auto-flips for readability. Job-status colors (quoted / active / paid…) stay fixed — they carry meaning.
        </div>
      </div>
      )}

      {/* Primary trade — tailors rate, materials, checklist, units, Grizz copy, starters */}
      {show("business") && (
      <div className="cd mb">
        <h4 style={{ fontSize: 16, marginBottom: 4, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon name={tradeConfig(org.primary_trade).icon} size={16} color="var(--color-primary)" />
          {t("ops.primaryTrade")}
        </h4>
        <div className="dim" style={{ fontSize: 12.5, marginBottom: 12 }}>
          {t("ops.primaryTradeHelp")}
        </div>
        <select
          value={resolvePrimaryTrade(org.primary_trade)}
          onChange={(e) => savePrimaryTrade(e.target.value)}
          style={{ width: "100%", fontSize: 15 }}
        >
          {TRADE_IDS.map((id) => (
            <option key={id} value={id}>{tradeName(id)}</option>
          ))}
        </select>
        <div className="dim" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.5 }}>
          Re-tailors the default labor rate ({usd(tradeConfig(resolvePrimaryTrade(org.primary_trade)).defaultRate)}/hr),
          materials, inspection checklist, and quote units. Per-trade rates you set by hand stay put.
        </div>
      </div>
      )}

      {/* Editable business info */}
      {show("business") && (
      <div className="cd mb">
        <h4
          style={{
            fontSize: 16,
            marginBottom: 8,
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <Icon name="briefcase" size={16} color="var(--color-primary)" />
          {t("settings.businessInfo")}
        </h4>
        {[
          { label: "Business Name", field: "name", value: org.name },
          { label: "Phone", field: "phone", value: org.phone },
          { label: "Email", field: "email", value: org.email },
          { label: "Address", field: "address", value: org.address },
          { label: "License #", field: "license_num", value: org.license_num },
        ].map((f, i) => (
          <div key={f.field}>
            <div style={{ marginBottom: 6 }}>
              <label className="sl" style={{ fontSize: 14 }}>
                {f.label}
              </label>
              <input
                key={`${f.field}-${f.value}`}
                defaultValue={f.value || ""}
                onBlur={async (e) => {
                  const val = e.target.value.trim();
                  if (val !== (f.value || "")) {
                    if (!(await db.patch("organizations", org.id, { [f.field]: val }))) return;
                    await refreshOrg();
                    useStore.getState().showToast(`${f.label} updated`, "success");
                  }
                }}
                style={{ fontSize: 15 }}
              />
            </div>
            {/* Slug sits right under Business Name — it's the public-facing
                URL handle so it pairs with the business identity. */}
            {i === 0 && (
              <div style={{ marginBottom: 6 }}>
                <label className="sl" style={{ fontSize: 14 }}>
                  Public URL slug
                </label>
                <input
                  value={slugDraft}
                  onChange={(e) => setSlugDraft(e.target.value)}
                  onBlur={saveSlug}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  }}
                  disabled={savingSlug}
                  placeholder="your-business"
                  style={{ fontSize: 15 }}
                />
                <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
                  Your card: www.creedhm.com/card/
                  <span style={{ color: "var(--color-primary)" }}>
                    {normalizeSlug(slugDraft) || "your-slug"}
                  </span>
                  {" · "}lowercase, letters/numbers/hyphens, 3–32 chars
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      )}

      {/* Public card content — headline + services shown on /card/[slug]. */}
      {show("brand") && (
      <div className="cd mb">
        <h4 style={{ fontSize: 16, marginBottom: 4, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon name="card" size={16} color="var(--color-primary)" />
          Public card
        </h4>
        <div className="dim" style={{ fontSize: 12.5, marginBottom: 12 }}>
          Headline &amp; services on your shareable business card
          {org.site_slug && (
            <>
              {" · "}
              <a href={`/card/${org.site_slug}`} target="_blank" rel="noreferrer" style={{ color: "var(--color-primary)" }}>
                preview
              </a>
            </>
          )}
        </div>

        <div style={{ marginBottom: 10 }}>
          <label className="sl" style={{ fontSize: 14 }}>Headline / tagline</label>
          <input
            value={headlineDraft}
            onChange={(e) => setHeadlineDraft(e.target.value)}
            onBlur={async () => {
              const v = headlineDraft.trim();
              let cur = "";
              try { cur = (org.site_content ? JSON.parse(org.site_content).headline : "") || ""; } catch { /* */ }
              if (v !== cur) {
                if (!(await saveCardContent({ headline: v }))) return;
                useStore.getState().showToast("Headline updated", "success");
              }
            }}
            placeholder="Serving the greater metro area"
            style={{ fontSize: 15 }}
          />
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
            Blank = &ldquo;Serving {"{city}"}&rdquo; from your address.
          </div>
        </div>

        {/* Optional photo — a headshot / team / work shot on the card. */}
        <div style={{ marginBottom: 10 }}>
          <label className="sl" style={{ fontSize: 14 }}>Photo <span className="dim">· optional</span></label>
          <div className="dim" style={{ fontSize: 12, margin: "2px 0 8px" }}>
            A headshot, team, or work photo shown on your card. Leave it off if you&rsquo;d rather not.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {cardPhotoUrl ? (
              <img src={cardPhotoUrl} alt="Card photo" style={{ width: 58, height: 58, borderRadius: "50%", objectFit: "cover", border: "1px solid var(--color-border-dark-2)", flexShrink: 0 }} />
            ) : (
              <div style={{ width: 58, height: 58, borderRadius: "50%", background: "var(--color-card-dark-2)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <Icon name="photo" size={22} color="var(--color-dim)" />
              </div>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <label className="bo" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, cursor: photoUploading ? "not-allowed" : "pointer", opacity: photoUploading ? 0.6 : 1 }}>
                <Icon name="camera" size={14} /> {photoUploading ? "Uploading…" : cardPhotoUrl ? "Change photo" : "Upload photo"}
                <input
                  type="file"
                  accept="image/*"
                  disabled={photoUploading}
                  style={{ display: "none" }}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) onCardPhotoFile(f); e.target.value = ""; }}
                />
              </label>
              {cardPhotoUrl && (
                <button
                  className="bo"
                  onClick={async () => {
                    if (!await useStore.getState().showConfirm("Remove Photo", "Remove the photo from your card?")) return;
                    if (!(await saveCardContent({ photoUrl: null }))) return;
                    useStore.getState().showToast("Photo removed", "success");
                  }}
                  style={{ fontSize: 13 }}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        <div>
          <label className="sl" style={{ fontSize: 14 }}>
            Services <span className="dim">· one per line</span>
          </label>
          <textarea
            value={servicesDraft}
            onChange={(e) => setServicesDraft(e.target.value)}
            onBlur={async () => {
              const arr = servicesDraft.split("\n").map((s) => s.trim()).filter(Boolean);
              let cur: string[] = [];
              try {
                const c = org.site_content ? JSON.parse(org.site_content) : {};
                cur = Array.isArray(c.services) ? c.services : [];
              } catch { /* */ }
              if (JSON.stringify(arr) !== JSON.stringify(cur)) {
                if (!(await saveCardContent({ services: arr }))) return;
                useStore.getState().showToast("Services updated", "success");
              }
            }}
            placeholder={"Repairs & maintenance\nRemodels & renovations\nInspections & estimates"}
            style={{ fontSize: 15, minHeight: 94, width: "100%" }}
          />
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
            Up to 6 show as colored chips. Blank = your licensed trades, then a default list.
          </div>
        </div>
      </div>
      )}

      {/* Text messaging — policy links for the approval page's consent box. */}
      {show("texting") && (
      <div className="cd mb">
        <h4 style={{ fontSize: 16, marginBottom: 4, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Icon name="phone" size={16} color="var(--color-primary)" />
          Text messaging
        </h4>
        <div className="dim" style={{ fontSize: 12.5, marginBottom: 12 }}>
          Linked next to the optional &ldquo;text me&rdquo; box customers see when they approve a
          quote. Carriers require both pages before they&rsquo;ll approve business texting.
        </div>
        {([
          { key: "privacyUrl", label: "Privacy policy URL", draft: privacyUrlDraft, set: setPrivacyUrlDraft, ph: "https://yourbusiness.com/privacy" },
          { key: "smsTermsUrl", label: "SMS terms URL", draft: smsTermsUrlDraft, set: setSmsTermsUrlDraft, ph: "https://yourbusiness.com/sms-terms" },
        ] as const).map((f) => (
          <div key={f.key} style={{ marginBottom: 10 }}>
            <label className="sl" style={{ fontSize: 14 }}>{f.label}</label>
            <input
              value={f.draft}
              onChange={(e) => f.set(e.target.value)}
              onBlur={async () => {
                const v = f.draft.trim();
                if (v && !/^https:\/\/\S+\.\S+/.test(v)) {
                  useStore.getState().showToast("Use a full https:// link", "warning");
                  return;
                }
                let cur = "";
                try { cur = (org.site_content ? JSON.parse(org.site_content)[f.key] : "") || ""; } catch { /* */ }
                if (v !== cur) {
                  if (!(await saveCardContent({ [f.key]: v }))) return;
                  useStore.getState().showToast(`${f.label.replace(" URL", "")} link saved`, "success");
                }
              }}
              placeholder={f.ph}
              inputMode="url"
              autoCapitalize="off"
              style={{ fontSize: 15 }}
            />
          </div>
        ))}
      </div>
      )}
    </>
  );
}
