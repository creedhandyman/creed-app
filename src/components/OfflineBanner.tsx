"use client";
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { onUploadsChange, waitingUploads } from "@/lib/offline-uploads";
import { t } from "@/lib/i18n";

/** How long something may be on its way before the strip mentions it: an
 *  ordinary save with a good signal never shows it. */
const SHOW_AFTER_MS = 6000;

// Compact relative-time for the "last synced" label. No dep — the codebase
// has no time-ago helper and this is the only place that needs one.
function ago(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return t("sync.justNow");
  const m = Math.floor(s / 60);
  if (m < 60) return t("sync.minAgo").replace("{n}", String(m));
  const h = Math.floor(m / 60);
  if (h < 24) return t("sync.hAgo").replace("{n}", String(h));
  return t("sync.dAgo").replace("{n}", String(Math.floor(h / 24)));
}

/**
 * Slim amber strip. Shown while the app is serving the last cached snapshot
 * (no network): the data isn't live, and how old it is. Also shown WITH a
 * signal while photos, notes or other changes are still only on this phone:
 * what's waiting, and a Send now button. Gone the moment everything is in.
 */
export default function OfflineBanner() {
  const offline = useStore((s) => s.usingOfflineData);
  const lastSyncedAt = useStore((s) => s.lastSyncedAt);
  const writes = useStore((s) => s.pendingWrites);
  const notes = useStore((s) => s.pendingNotes);
  const uploads = useStore((s) => s.pendingUploads);
  const syncNow = useStore((s) => s.syncNow);
  const [, tick] = useState(0);
  const [late, setLate] = useState(false);
  const [stuck, setStuck] = useState(0);
  const [sending, setSending] = useState(false);
  const waiting = writes + uploads > 0;

  // Keep the relative label fresh while the network stays down. loadAll
  // re-setting the same `usingOfflineData: true` won't re-render (Zustand
  // bails on unchanged selected values), so drive it from a local timer.
  useEffect(() => {
    if (!offline) return;
    const iv = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(iv);
  }, [offline]);

  useEffect(() => {
    if (!waiting) { setLate(false); return; }
    const id = setTimeout(() => setLate(true), SHOW_AFTER_MS);
    return () => clearTimeout(id);
  }, [waiting]);

  // Photos that have a signal but keep being refused.
  useEffect(() => {
    const look = () => void waitingUploads().then((l) => setStuck(l.filter((w) => w.stuck).length));
    look();
    return onUploadsChange(look);
  }, []);

  if (!offline && !(waiting && late)) return null;

  const others = writes - notes;
  const count = (n: number, one: string, many: string) => (n > 0 ? t(n === 1 ? one : many).replace("{n}", String(n)) : "");
  const what = [
    count(uploads, "sync.photo", "sync.photos"),
    count(notes, "sync.note", "sync.notes"),
    count(others, "sync.change", "sync.changes"),
  ].filter(Boolean).join(", ");

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "sticky",
        top: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: "6px 12px",
        background: "#3a2a08",
        borderBottom: "1px solid #5a3f0a",
        color: "#f5c451",
        fontSize: 12.5,
        fontWeight: 600,
        letterSpacing: 0.2,
        textAlign: "center",
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: "50%",
          background: "#f5c451",
          flexShrink: 0,
        }}
      />
      <span>
        {offline && <>{t("sync.offline")}{lastSyncedAt ? ` · ${t("sync.last").replace("{when}", ago(lastSyncedAt))}` : ""}{waiting ? " · " : ""}</>}
        {waiting && t(offline ? "sync.willSend" : "sync.waiting").replace("{what}", what)}
        {!offline && stuck > 0 ? ` ${t("sync.stuck").replace("{n}", String(stuck))}` : ""}
      </span>
      {!offline && (
        <button
          type="button"
          disabled={sending}
          onClick={async () => { setSending(true); try { await syncNow(); } finally { setSending(false); } }}
          style={{ flexShrink: 0, background: "none", border: "1px solid #f5c451", borderRadius: 8, color: "#f5c451", fontSize: 12.5, fontWeight: 700, padding: "4px 10px", cursor: "pointer", opacity: sending ? 0.6 : 1 }}
        >
          {t(sending ? "sync.sending" : "sync.sendNow")}
        </button>
      )}
    </div>
  );
}
