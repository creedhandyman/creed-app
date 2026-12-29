"use client";
import { useStore } from "@/lib/store";
import { compressImage } from "@/lib/image";
import { t } from "@/lib/i18n";
import { enqueueUpload, flushUploads, sendJobPhoto, waitingUploads, wasDiscarded } from "@/lib/offline-uploads";

/** The tags a crew picks before snapping (the Before / Work / After toggle). */
export type JobPhotoTag = "before" | "work" | "after";
export const JOB_PHOTO_TAGS: JobPhotoTag[] = ["before", "work", "after"];

/**
 * Add photos to a job — the ONE path for Work mode and the Jobs tab:
 *   1. shrink a very big photo (over 1.5 MB) to 2560px;
 *   2. save EVERY picture on the phone first (lib/offline-uploads), so no
 *      signal, a dropped upload or a closed app loses nothing;
 *   3. send them: up to the public bucket under gallery/{job}/ and onto the
 *      job with their tag. What can't go now goes by itself later, and shows
 *      on the job as waiting until then.
 * Toasts its own outcome.
 */
export async function uploadJobPhotos(jobId: string, picked: File[], tag: JobPhotoTag): Promise<void> {
  const saved: string[] = [];
  let sent = 0;
  let lost = 0;
  for (const raw of picked) {
    // 2560px / 0.85 keeps a phone-camera shot sharp (it used to shrink to 1600px).
    const file = raw.size > 1_500_000 ? await compressImage(raw, 2560, 0.85).catch(() => raw) : raw;
    const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "jpg";
    const meta = { jobId, tag, path: `gallery/${jobId}/${Date.now()}_${Math.random().toString(36).slice(2, 12)}.${ext}` };
    const id = await enqueueUpload("job-photo", file, meta);
    if (id) saved.push(id);
    // The phone can't store it: straight up, or say it's lost.
    else if ((await sendJobPhoto(file, meta)).state === "done") sent++;
    else lost++;
  }
  const { showToast } = useStore.getState();
  if (lost) showToast(t("wv.photoNotKept").replace("{n}", String(lost)), "error");
  // No signal: say so now rather than after the send gives up.
  if (saved.length && navigator.onLine === false) { showToast(t("wv.photoKept"), "info"); return; }
  await flushUploads();
  const left = new Set((await waitingUploads(jobId)).map((w) => w.id));
  const waiting = saved.filter((id) => left.has(id)).length;
  sent += saved.filter((id) => !left.has(id) && !wasDiscarded(id)).length;
  if (sent) void useStore.getState().loadAll();
  if (lost) return;
  if (waiting) showToast(t("wv.photoKept"), "info");
  else if (sent) showToast(t(sent > 1 ? "wv.photosSaved" : "wv.photoSaved").replace("{n}", String(sent)), "success");
}
