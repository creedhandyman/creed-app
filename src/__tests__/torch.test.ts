import { describeLens, listRearCameras, switchToFlashLens, swapToLens, videoHint, wideLens, wideZoomMin } from "@/lib/torch";

type Cap = { torch?: boolean; zoom?: { min: number; max: number } };
let open: string[] = []; // camera ids currently open
let events: string[] = [];

function track(id: string, caps: Cap) {
  const t = {
    readyState: "live",
    getCapabilities: () => caps,
    getSettings: () => ({ deviceId: id }),
    stop: () => { t.readyState = "ended"; open = open.filter((x) => x !== id); events.push(`stop:${id}`); },
  };
  return t as unknown as MediaStreamTrack;
}
const streamOf = (...tracks: MediaStreamTrack[]) => ({
  getVideoTracks: () => tracks,
  getAudioTracks: () => [],
  getTracks: () => tracks,
}) as unknown as MediaStream;

/** A phone: lenses by id, optional rule that refuses a second open camera. */
function phone(lenses: Record<string, Cap & { label?: string }>, refuseSecond = true) {
  const gum = jest.fn(async (c: { video: MediaTrackConstraints }) => {
    const exact = (c.video.deviceId as { exact?: string } | undefined)?.exact;
    const id = exact || Object.keys(lenses)[0];
    if (!lenses[id]) throw new Error("NotFoundError");
    if (refuseSecond && open.length) { events.push(`refused:${id}`); throw new Error("NotReadableError"); }
    open.push(id); events.push(`open:${id}`);
    return streamOf(track(id, lenses[id]));
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      userAgent: "Android", platform: "Linux armv8l", maxTouchPoints: 5,
      mediaDevices: {
        getUserMedia: gum,
        enumerateDevices: async () => Object.entries(lenses).map(([deviceId, l]) => ({ kind: "videoinput", deviceId, label: l.label ?? "camera2, facing back" })),
      },
    },
  });
  return gum;
}

beforeEach(() => { open = []; events = []; });

test("videoHint always asks for a sharp stream, capped at 4K", () => {
  expect(videoHint().width.ideal).toBe(1920);
  expect(videoHint(2560)).toEqual({ width: { ideal: 2560 }, height: { ideal: 1440 } });
  expect(videoHint(9000).width.ideal).toBe(3840);
});

test("wideZoomMin only reports a zoom that goes below 1", () => {
  expect(wideZoomMin(track("a", { zoom: { min: 0.5, max: 8 } }))).toBe(0.5);
  expect(wideZoomMin(track("a", { zoom: { min: 1, max: 8 } }))).toBeNull();
  expect(wideZoomMin(track("a", {}))).toBeNull();
});

test("the flash lens is found when the phone refuses two open cameras", async () => {
  // main (no torch) is open; lens "b" has the flash.
  phone({ a: {}, b: { torch: true }, c: {} });
  open = ["a"]; // the live preview
  const live = streamOf(track("a", {}));
  const r = await switchToFlashLens(live, videoHint());
  expect(r.torch).toBe(true);
  expect(describeLens(r.video).id).toBe("b");
  // the live camera was released BEFORE any other lens was opened
  expect(events.indexOf("stop:a")).toBeLessThan(events.indexOf("open:b"));
  expect(events.some((e) => e.startsWith("refused"))).toBe(false);
});

test("no lens has a flash: the original camera comes back", async () => {
  phone({ a: {}, b: {}, c: {} });
  open = ["a"];
  const r = await switchToFlashLens(streamOf(track("a", {})), videoHint());
  expect(r.torch).toBe(false);
  expect(describeLens(r.video).id).toBe("a");
  expect(open).toEqual(["a"]); // probes closed, original reopened
});

test("a single-lens phone is left alone", async () => {
  phone({ a: {} });
  open = ["a"];
  const live = streamOf(track("a", {}));
  const r = await switchToFlashLens(live, videoHint());
  expect(r).toEqual({ video: null, torch: false, wide: null });
  expect(events).toEqual([]); // nothing stopped or opened
});

test("a wide-zoom lens is reported even when the flash is on another lens", async () => {
  phone({ a: { zoom: { min: 0.5, max: 8 } }, b: { torch: true } });
  open = ["a"];
  const r = await switchToFlashLens(streamOf(track("a", { zoom: { min: 0.5, max: 8 } })), videoHint());
  expect(r.torch).toBe(true);
  expect(r.wide).toEqual({ id: "a", min: 0.5 });
});

test("iOS has no lens hunt", async () => {
  phone({ a: {}, b: { torch: true } });
  (navigator as unknown as { userAgent: string }).userAgent = "iPhone";
  expect(await listRearCameras()).toEqual([]);
  expect((await switchToFlashLens(streamOf(track("a", {})), videoHint())).video).toBeNull();
});

test("swapToLens falls back to the previous lens if the new one is refused", async () => {
  phone({ a: {}, b: {} });
  open = ["a"];
  const live = streamOf(track("a", {}));
  // "zzz" doesn't exist -> falls back to "a"
  const r = await swapToLens(live, "zzz", "a", videoHint());
  expect(r.ok).toBe(false);
  expect(describeLens(r.video).id).toBe("a");
});

test("wideLens picks a lens whose own name says wide", () => {
  expect(wideLens([{ id: "1", label: "camera2 0" }, { id: "2", label: "Back Ultra Wide Camera" }])?.id).toBe("2");
  expect(wideLens([{ id: "1", label: "camera2 0, facing back" }])).toBeNull();
});
