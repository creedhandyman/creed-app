"use client";
import { useState } from "react";
import { useStore } from "@/lib/store";
import { Icon, type IconName } from "@/components/Icon";
import TopBar from "@/components/TopBar";
import UserGuideModal from "@/components/UserGuideModal";
import GrizzChat from "@/components/GrizzChat";
import Grizz from "@/components/Grizz";
import { t } from "@/lib/i18n";
import { useBackLayer } from "@/lib/back-layer";
import { useTextsStore, TEXTS_TAB_VISIBLE } from "@/lib/texts-client";

interface Props {
  setPage: (p: string) => void;
  openSettings: () => void;
  // Opens Operations, optionally deep-linked to a sub-tab (e.g. the
  // Customers tile jumps straight to Operations -> customers).
  openOps: (tab?: string) => void;
}

/**
 * The "More" hub — the overflow destination for the 5-tab nav. Holds the
 * tabs that came off the bar (Schedule, Quests, Operations) plus Customers,
 * Mileage, Business settings, the Fix-it helper and Ask Grizz (personal
 * settings = the profile card). Reached via the menu (three-lines) tab.
 */
export default function MoreHub({ setPage, openSettings, openOps }: Props) {
  const user = useStore((s) => s.user);
  const org = useStore((s) => s.org);
  const darkMode = useStore((s) => s.darkMode);
  const [showGuide, setShowGuide] = useState(false);
  // Ask Grizz = the chat for owners / managers (GrizzChat, which links to the
  // guide); crew still open the "How Creed works" guide directly.
  const [showChat, setShowChat] = useState(false);
  const textsUnread = useTextsStore((s) => s.unread);
  // Android back closes Ask Grizz instead of leaving More.
  useBackLayer(showGuide, () => setShowGuide(false));
  useBackLayer(showChat, () => setShowChat(false));

  const name = user?.name || "—";
  const initials =
    name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "?";
  const roleLabel = user?.role ? t(`team.role${user.role.charAt(0).toUpperCase()}${user.role.slice(1)}`) : "";

  // Role gate: techs/apprentices don't manage the business, so the admin
  // tiles never render for them — Customers (CRM) is hidden outright, and
  // the Operations tile becomes "Time Off" (Operations already roots
  // non-admins at HR; this makes the tile honest about where it goes).
  const isAdmin = user?.role === "owner" || user?.role === "manager";

  const tiles: {
    id: string; icon: IconName; name: string; sub: string; color: string; tint: string; onClick: () => void; badge?: number;
  }[] = [
    // Customer texts on the business number — only for businesses that text.
    ...(TEXTS_TAB_VISIBLE && org?.auto_sms_enroute === true
      ? [{ id: "texts", icon: "texts" as IconName, name: t("more.texts"), sub: t("more.textsSub"), color: "#38bdf8", tint: "rgba(56,189,248,.16)", onClick: () => setPage("texts"), badge: textsUnread }]
      : []),
    { id: "time", icon: "time", name: t("more.time"), sub: t("more.timeSub"), color: "#13c06a", tint: "rgba(19,192,106,.16)", onClick: () => setPage("time") },
    { id: "quests", icon: "trophy", name: t("more.quests"), sub: t("more.questsSub"), color: "var(--color-violet)", tint: "rgba(157,78,221,.16)", onClick: () => setPage("quests") },
    isAdmin
      ? { id: "ops", icon: "ops", name: t("more.operations"), sub: t("more.operationsSub"), color: "#3aa0ff", tint: "rgba(58,160,255,.14)", onClick: () => openOps() }
      : { id: "ops", icon: "leaf", name: t("nav.timeOff"), sub: t("more.timeOffSub"), color: "#3aa0ff", tint: "rgba(58,160,255,.14)", onClick: () => openOps() },
    ...(isAdmin
      ? [{ id: "clients", icon: "clients" as IconName, name: t("more.customers"), sub: t("more.customersSub"), color: "#3ee08f", tint: "rgba(0,204,102,.14)", onClick: () => openOps("customers") }]
      : []),
    { id: "mileage", icon: "mileage", name: t("more.mileage"), sub: t("more.mileageSub"), color: "#14b8a6", tint: "rgba(20,184,166,.16)", onClick: () => setPage("mileage") },
    // Crew Map shows everyone's clock-in locations — owners/managers only.
    ...(isAdmin
      ? [{ id: "map", icon: "map" as IconName, name: t("more.crewMap"), sub: t("more.crewMapSub"), color: "#3ee08f", tint: "rgba(0,204,102,.14)", onClick: () => setPage("map") }]
      : []),
    // Flip Mode — the org's own buy/renovate/resell deals. Owner/manager only
    // (investor money; flip_projects RLS is owner/manager too).
    ...(isAdmin
      ? [{ id: "flip", icon: "trending" as IconName, name: t("more.flip"), sub: t("more.flipSub"), color: "var(--flip-gold)", tint: "rgba(255,204,0,.14)", onClick: () => setPage("flip") }]
      : []),
    // Personal settings open from the profile card above (no duplicate tile).
    ...(isAdmin
      ? [{ id: "biz", icon: "settings" as IconName, name: t("more.businessSettings"), sub: t("more.businessSettingsSub"), color: "#06b6d4", tint: "rgba(6,182,212,.14)", onClick: () => openOps("settings") }]
      : []),
    // AI repair helper (photo → step-by-step) — everyone, crew included.
    { id: "fixit", icon: "troubleshoot", name: t("more.troubleshoot"), sub: t("more.troubleshootSub"), color: "#94a3b8", tint: "rgba(148,163,184,.16)", onClick: () => setPage("troubleshoot") },
    { id: "grizz", icon: "info", name: t("more.askGrizz"), sub: t(isAdmin ? "more.askGrizzSubAdmin" : "more.askGrizzSub"), color: "#f5b400", tint: "rgba(245,180,0,.14)", onClick: () => (isAdmin ? setShowChat(true) : setShowGuide(true)) },
  ];

  return (
    <div className="fi">
      <TopBar title={t("nav.more")} icon="menu" color="#14b8a6" />

      {/* Profile -> Settings (Account) */}
      <div className="cd mb" onClick={openSettings} style={{ display: "flex", alignItems: "center", gap: 11, cursor: "pointer", padding: 13 }}>
        <div style={{ width: 42, height: 42, borderRadius: "50%", background: "var(--color-card-dark-3)", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "Oswald", fontWeight: 600, color: darkMode ? "#cdd6e6" : "#5a6175", flexShrink: 0 }}>{initials}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: "Oswald", fontWeight: 600, fontSize: 17 }}>{name}</div>
          <div style={{ fontSize: 13, color: "var(--color-success)" }}>{roleLabel}{org?.name ? ` · ${org.name}` : ""}</div>
        </div>
        <Icon name="next" size={18} color="var(--color-dim)" />
      </div>

      {/* Relocated tabs + Customers / Mileage / Fix-it helper / Ask Grizz */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 11, marginBottom: 11 }}>
        {tiles.map((tile, i) => {
          // An odd tile count leaves the last tile alone with an empty cell
          // beside it (e.g. the tech view). Span the
          // odd last one across both columns so the grid fills evenly.
          const spanFull = tiles.length % 2 === 1 && i === tiles.length - 1;
          return (
            <div key={tile.id} className="cd" onClick={tile.onClick} style={{ cursor: "pointer", padding: 14, position: "relative", ...(spanFull ? { gridColumn: "1 / -1" } : {}) }}>
              {!!tile.badge && (
                <span style={{ position: "absolute", top: 10, right: 10, minWidth: 20, height: 20, padding: "0 6px", borderRadius: 10, background: tile.color, color: "#04131c", fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>
                  {tile.badge > 99 ? "99+" : tile.badge}
                </span>
              )}
              <div style={{ width: 40, height: 40, borderRadius: 12, background: tile.tint, display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 10, overflow: "hidden" }}>
                {tile.id === "grizz"
                  ? <Grizz pose="point" size={30} />
                  : <Icon name={tile.icon} size={20} color={tile.color} />}
              </div>
              <div style={{ fontFamily: "Oswald", fontWeight: 600, fontSize: 16, letterSpacing: ".3px" }}>{tile.name}</div>
              <div style={{ fontSize: 12, color: "var(--color-dim)", marginTop: 2 }}>{tile.sub}</div>
            </div>
          );
        })}
      </div>

      {showChat && <GrizzChat onClose={() => setShowChat(false)} setPage={setPage} openGuide={() => { setShowChat(false); setShowGuide(true); }} />}
      {showGuide && <UserGuideModal onClose={() => setShowGuide(false)} />}
    </div>
  );
}
