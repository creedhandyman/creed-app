"use client";
/**
 * A job's photos that are on this phone but not on the job yet (no signal, or
 * still going up). Shown in the photo grids with a badge, so nobody retakes a
 * picture that's only waiting.
 */
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { onUploadsChange, removeUpload, waitingUploads } from "@/lib/offline-uploads";
import { Icon } from "./Icon";

export interface WaitingPhoto { id: string; tag: string; stuck: boolean; preview: string; url: string }

export function useWaitingPhotos(jobId: string | null | undefined): WaitingPhoto[] {
  const [photos, setPhotos] = useState<WaitingPhoto[]>([]);
  useEffect(() => {
    if (!jobId) { setPhotos([]); return; }
    let alive = true;
    const previews = new Map<string, string>(); // one per photo: blob: links must be freed
    const load = async () => {
      const list = (await waitingUploads(jobId)).filter((w) => w.kind === "job-photo");
      if (!alive) return;
      for (const [id, link] of previews) if (!list.some((w) => w.id === id)) { URL.revokeObjectURL(link); previews.delete(id); }
      setPhotos(list.map((w) => {
        if (!previews.has(w.id)) previews.set(w.id, URL.createObjectURL(w.blob));
        return { id: w.id, tag: w.tag, stuck: w.stuck, url: w.url, preview: previews.get(w.id)! };
      }));
    };
    void load();
    const off = onUploadsChange(() => void load());
    return () => { alive = false; off(); previews.forEach((link) => URL.revokeObjectURL(link)); };
  }, [jobId]);
  return photos;
}

export function WaitingTile({ photo, radius = 8 }: { photo: WaitingPhoto; radius?: number }) {
  const offline = useStore((s) => s.usingOfflineData);
  const discard = async () => {
    if (await useStore.getState().showConfirm(t("wv.discardPhoto"), t("wv.discardPhotoBody"), { confirmLabel: t("wv.discardPhoto"), danger: true })) await removeUpload(photo.id);
  };
  const label = t(photo.stuck ? "wv.waitStuck" : offline ? "wv.waitSignal" : "wv.waitUpload");
  return (
    <div style={{ position: "relative", aspectRatio: "1", borderRadius: radius, overflow: "hidden", border: `1.5px dashed ${photo.stuck ? "var(--color-accent-red)" : "#f5c451"}` }}>
      <img src={photo.preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", opacity: 0.6 }} />
      <button
        type="button"
        aria-label={t("wv.discardPhoto")}
        title={t("wv.discardPhoto")}
        onClick={(e) => { e.stopPropagation(); void discard(); }}
        style={{ position: "absolute", top: 3, right: 3, width: 24, height: 24, minHeight: 0, padding: 0, borderRadius: "50%", background: "rgba(0,0,0,.68)", border: "1px solid rgba(255,255,255,.35)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
      >
        <Icon name="close" size={13} color="#fff" />
      </button>
      <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "3px 4px", fontSize: 11, lineHeight: 1.2, fontWeight: 700, textAlign: "center", background: "rgba(0,0,0,.78)", color: photo.stuck ? "#ff9d9d" : "#f5c451" }}>
        {label}
      </span>
    </div>
  );
}
