import { assignPhotosOnce, keepEveryPhoto, OTHER_PHOTOS, photoNumbersToUrls, placeRoomPhotos } from "@/lib/voicewalk-photos";

const U = ["u1", "u2", "u3", "u4", "u5"];
const mk = (name: string, condition: string, photos: string[]) => ({ name, condition, notes: "", photos });

describe("photoNumbersToUrls", () => {
  it("maps numbers (and 'Photo 2' strings) to the real urls", () => {
    expect(photoNumbersToUrls([1, "Photo 3", "2"], U)).toEqual(["u1", "u3", "u2"]);
  });
  it("ignores numbers that don't exist, junk and repeats", () => {
    expect(photoNumbersToUrls([0, 6, 99, -1, 1.5, "x", null, 2, 2], U)).toEqual(["u2"]);
    expect(photoNumbersToUrls("1", U)).toEqual([]);
  });
});

describe("assignPhotosOnce", () => {
  it("shows a repeated photo under the item with the worse condition only", () => {
    const out = assignPhotosOnce([mk("Walls", "F", ["u1", "u2"]), mk("Flooring", "D", ["u1"]), mk("Door", "P", ["u1", "u3"])]);
    expect(out.map((i) => i.photos)).toEqual([["u2"], ["u1"], ["u3"]]);
  });
  it("on a tie the earlier item keeps it", () => {
    const out = assignPhotosOnce([mk("A", "F", ["u1"]), mk("B", "F", ["u1", "u2"])]);
    expect(out.map((i) => i.photos)).toEqual([["u1"], ["u2"]]);
  });
  it("lets a Fair/Poor/Damaged item keep a shared photo rather than end with none", () => {
    const out = assignPhotosOnce([mk("Walls", "F", ["u1"]), mk("Flooring", "D", ["u1"])]);
    expect(out.map((i) => i.photos)).toEqual([["u1"], ["u1"]]);
  });
  it("does that only for findings, not for an OK item", () => {
    const out = assignPhotosOnce([mk("Walls", "S", ["u1"]), mk("Flooring", "D", ["u1"])]);
    expect(out.map((i) => i.photos)).toEqual([[], ["u1"]]);
  });
  it("'Other photos' always loses a photo to a real item and vanishes when empty", () => {
    const out = assignPhotosOnce([mk(OTHER_PHOTOS, "S", ["u1", "u2"]), mk("Sink", "S", ["u1", "u2"])]);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("Sink");
  });
  it("repeats inside one item collapse", () => {
    expect(assignPhotosOnce([mk("A", "F", ["u1", "u1"])])[0].photos).toEqual(["u1"]);
  });
});

describe("keepEveryPhoto / placeRoomPhotos", () => {
  it("puts unplaced photos under Other photos", () => {
    const out = placeRoomPhotos([{ name: "Walls", condition: "F", notes: "scuffed", photoNumbers: [1, 2] }], U);
    expect(out.map((i) => i.name)).toEqual(["Walls", OTHER_PHOTOS]);
    expect(out[1].photos).toEqual(["u3", "u4", "u5"]);
  });
  it("a wrong number is dropped and that photo is not lost", () => {
    const out = placeRoomPhotos([{ name: "Walls", condition: "F", notes: "", photoNumbers: [1, 42] }], ["u1", "u2"]);
    expect(out[0].photos).toEqual(["u1"]);
    expect(out[1]).toMatchObject({ name: OTHER_PHOTOS, photos: ["u2"] });
  });
  it("every upload appears exactly once when the AI repeats and skips", () => {
    const out = placeRoomPhotos([
      { name: "Walls", condition: "F", notes: "", photoNumbers: [1, 2, 3] },
      { name: "Floor", condition: "P", notes: "", photoNumbers: [1, 2] },
      { name: "Door", condition: "D", notes: "", photoNumbers: [2] },
    ], U);
    const all = out.flatMap((i) => i.photos);
    expect(new Set(all)).toEqual(new Set(U));
    expect(all.length).toBe(U.length);
  });
  it("no items but photos: nothing is lost", () => {
    expect(placeRoomPhotos([], ["u1"])).toEqual([{ name: OTHER_PHOTOS, condition: "S", notes: "", photos: ["u1"] }]);
  });
  it("adds to an existing Other photos item", () => {
    const out = keepEveryPhoto([mk(OTHER_PHOTOS, "S", ["u1"])], ["u1", "u2"]);
    expect(out[0].photos).toEqual(["u1", "u2"]);
  });
});

describe("second take of the same room (Inspector merge)", () => {
  it("does not bring repeats back", () => {
    // Take 1 left Walls [u1] and Other [u2]; take 2 (u3, u4) shares u3 and
    // re-claims u2 for Floor. After the name-keyed merge:
    const merged = assignPhotosOnce([
      mk("Walls", "P", ["u1", "u3"]),
      mk("Floor", "F", ["u3", "u4", "u2"]),
      mk(OTHER_PHOTOS, "S", ["u2"]),
    ]);
    const all = merged.flatMap((i) => i.photos);
    expect([...all].sort()).toEqual(["u1", "u2", "u3", "u4"]);
  });
});
