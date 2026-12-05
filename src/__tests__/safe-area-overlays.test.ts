/**
 * 2.0 sweep: full-screen overlays put their close button at a fixed 12-16px
 * from the top, which is under the notch / Dynamic Island in the installed
 * iPhone app (viewport-fit=cover), so the camera and the receipt photo viewer
 * could not be closed. Source guard: these are not unit-rendered.
 */
import { readFileSync } from "fs";
import { join } from "path";

const read = (...p: string[]) => readFileSync(join(__dirname, "..", "components", ...p), "utf8");

describe("full-screen overlays respect the top safe area", () => {
  it("CameraModal header", () => {
    expect(read("CameraModal.tsx")).toContain('padding: "calc(14px + env(safe-area-inset-top, 0px)) 16px 14px"');
  });
  it("Jobs receipt photo viewer close button and Open original link", () => {
    const src = read("screens", "Jobs.tsx");
    expect(src).toContain('top: "calc(12px + env(safe-area-inset-top, 0px))"');
    expect(src).toContain('top: "calc(16px + env(safe-area-inset-top, 0px))"');
  });
});
