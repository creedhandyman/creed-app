/**
 * Camera lens helpers (flash + wide view), shared by the in-app camera
 * (CameraModal) and the Voice Walk camera.
 *
 * Web torch control is non-standard and very device-specific. Multi-lens phones
 * (e.g. Galaxy S23 Ultra) expose a controllable `torch` on only ONE rear lens,
 * usually not the one `facingMode: "environment"` picks. And many Android
 * phones refuse to open a SECOND camera while the first stream is live, so the
 * old "probe the other lenses while the preview runs" silently found nothing.
 * `switchToFlashLens` therefore releases the live camera BEFORE it probes, and
 * reopens a camera if no lens has a flash, so the caller is never left blank.
 * Audio is never touched (Voice Walk keeps recording): callers get a
 * VIDEO-ONLY stream back and splice it with their own audio tracks.
 *
 * Wide view: some phones let the zoom go below 1 (`zoom.min < 1` is the
 * ultra-wide); `wideZoomMin` reports it. Phones that don't expose it simply get
 * no wide button.
 *
 * iOS Safari/WebKit has no web torch or zoom API, so the lens hunt no-ops on
 * iOS and the flash / wide buttons stay hidden there.
 */

export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * Resolution hint for getUserMedia. Without one, phones hand back 640x480 and
 * every photo comes out soft. `ideal` never fails on a lesser camera.
 * `edge` is the longest side the caller will keep (default 1920).
 */
export function videoHint(edge = 1920): { width: { ideal: number }; height: { ideal: number } } {
  const w = Math.min(3840, Math.max(1920, Math.round(edge)));
  return { width: { ideal: w }, height: { ideal: Math.round((w * 9) / 16) } };
}

/** True if the track reports a controllable torch capability. */
export function trackHasTorch(track: MediaStreamTrack | undefined): boolean {
  const caps = track?.getCapabilities?.() as
    | (MediaTrackCapabilities & { torch?: boolean })
    | undefined;
  return !!caps?.torch;
}

/** The track's lowest zoom if it can go wider than 1x (ultra-wide), else null. */
export function wideZoomMin(track: MediaStreamTrack | undefined): number | null {
  const z = (track?.getCapabilities?.() as (MediaTrackCapabilities & { zoom?: { min?: number; max?: number } }) | undefined)?.zoom;
  const min = z?.min;
  return typeof min === "number" && min > 0 && min < 1 ? min : null;
}

/** Zoom a track (1 = normal, wideZoomMin() = wide). Resolves false if refused. */
export async function setTrackZoom(track: MediaStreamTrack | undefined, zoom: number): Promise<boolean> {
  if (!track) return false;
  try {
    await (track.applyConstraints as (c: MediaTrackConstraints & { advanced?: Array<{ zoom?: number }> }) => Promise<void>)({
      advanced: [{ zoom }],
    });
    return true;
  } catch {
    return false;
  }
}

export interface RearCam { id: string; label: string }

/**
 * The rear cameras (everything not obviously front-facing), minus `skipId`.
 * Call it while a stream is live so the device labels are filled in.
 */
export async function listRearCameras(skipId?: string): Promise<RearCam[]> {
  if (isIOS() || typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    return (await navigator.mediaDevices.enumerateDevices())
      .filter((d) => d.kind === "videoinput" && d.deviceId && d.deviceId !== skipId && !/front|user|face|selfie/i.test(d.label))
      .map((d) => ({ id: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

/** A separate lens whose own name says it is the ultra-wide, if any phone
 *  gives such names. (Most Android builds say only "camera2 2, facing back".) */
export function wideLens(cams: RearCam[]): RearCam | null {
  return cams.find((c) => /ultra|wide|0[.,]5/i.test(c.label)) || null;
}

const CACHE_KEY = "c_torch_cam";
const readCache = (): string => { try { return localStorage.getItem(CACHE_KEY) || ""; } catch { return ""; } };
const writeCache = (id: string) => { try { if (id) localStorage.setItem(CACHE_KEY, id); else localStorage.removeItem(CACHE_KEY); } catch { /* private mode */ } };

const stopAll = (s: MediaStream | null | undefined) => s?.getTracks().forEach((t) => t.stop());

/** Open one camera, video only (never audio). Throws if the phone refuses. */
export function openVideo(constraints: MediaTrackConstraints): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
}

/** What a lens can do, read off its live video track. */
export interface LensInfo {
  /** The camera's deviceId ("" when the phone doesn't say). */
  id: string;
  torch: boolean;
  /** Lowest zoom when this lens can go wide (< 1), else null. */
  wideMin: number | null;
}

export function describeLens(stream: MediaStream | null | undefined): LensInfo {
  const t = stream?.getVideoTracks()[0];
  return { id: t?.getSettings?.().deviceId || "", torch: trackHasTorch(t), wideMin: wideZoomMin(t) };
}

/**
 * Swap the live video to another lens by deviceId. Stops `current`'s VIDEO
 * tracks first (two open cameras are refused), opens `id`, and returns the new
 * video-only stream. If that fails it reopens `fallbackId` (the lens we were
 * on) so the preview never stays black; null only if both fail.
 */
export async function swapToLens(
  current: MediaStream | null,
  id: string,
  fallbackId: string,
  hint: MediaTrackConstraints,
): Promise<{ video: MediaStream | null; ok: boolean }> {
  current?.getVideoTracks().forEach((t) => t.stop());
  try {
    return { video: await openVideo({ deviceId: { exact: id }, ...hint }), ok: true };
  } catch (e) {
    console.warn("Lens switch failed:", e);
  }
  const back = await openVideo(fallbackId ? { deviceId: { exact: fallbackId }, ...hint } : { facingMode: { ideal: "environment" }, ...hint })
    .catch(() => openVideo({ facingMode: { ideal: "environment" } }))
    .catch(() => null);
  return { video: back, ok: false };
}

/**
 * Put the flash lens on screen. `current` is a live stream whose video track
 * has NO torch. We release its video track (the phone must not have two
 * cameras open), try the other rear lenses one at a time (the one that worked
 * last time first), and return the first that reports a torch. If none does we
 * reopen the camera we started with. Only video tracks are stopped, so audio
 * on `current` keeps running.
 *
 * Returns the new VIDEO-ONLY stream (null = nothing else to try and `current`
 * was left untouched), whether it has a flash, and every lens seen that can go
 * wide (so the caller can offer a wide button even if the flash lens can't).
 */
export async function switchToFlashLens(
  current: MediaStream,
  hint: MediaTrackConstraints,
): Promise<{ video: MediaStream | null; torch: boolean; wide: { id: string; min: number | null } | null }> {
  if (isIOS()) return { video: null, torch: false, wide: null };
  const first = describeLens(current);
  let wide: { id: string; min: number | null } | null = first.wideMin && first.id ? { id: first.id, min: first.wideMin } : null;
  let cams = await listRearCameras(first.id);
  if (!cams.length) return { video: null, torch: false, wide };
  if (!wide) { const w = wideLens(cams); if (w) wide = { id: w.id, min: null }; }
  const cached = readCache();
  cams = [...cams.filter((c) => c.id === cached), ...cams.filter((c) => c.id !== cached)];

  // The phone refuses two open cameras: let go of this one first.
  current.getVideoTracks().forEach((t) => t.stop());

  for (const cam of cams) {
    let s: MediaStream | null = null;
    try {
      s = await openVideo({ deviceId: { exact: cam.id }, ...hint });
      const info = describeLens(s);
      if (!wide && info.wideMin) wide = { id: cam.id, min: info.wideMin };
      if (info.torch) { writeCache(cam.id); return { video: s, torch: true, wide }; }
    } catch (e) {
      console.warn("Flash lens probe failed:", cam.label || cam.id, e);
    }
    stopAll(s);
  }
  writeCache("");

  // No lens has a flash: get the original camera back.
  const again = await openVideo(first.id ? { deviceId: { exact: first.id }, ...hint } : { facingMode: { ideal: "environment" }, ...hint })
    .catch(() => openVideo({ facingMode: { ideal: "environment" } }))
    .catch(() => null);
  return { video: again, torch: false, wide };
}
