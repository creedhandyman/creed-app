/**
 * One home for how Voice Walk photos land on inspection items.
 *
 * The AI used to write the photo URLs itself and was told a photo could belong
 * to several items, so one photo sat under up to 4 items, one link pointed at a
 * file that was never uploaded, and some uploads were left out of the report.
 * Now: the AI answers with photo NUMBERS (Photo 1, Photo 2...), code maps them
 * to the real URLs, each photo shows once, and none is ever lost.
 */

export const OTHER_PHOTOS = "Other photos";

interface PhotoItem { name: string; condition: string; notes: string; photos: string[]; }

const SEV: Record<string, number> = { S: 0, F: 1, P: 2, D: 3 };
const sev = (c: string) => SEV[String(c || "S").toUpperCase()] ?? 0;
const isOther = (it: { name: string }) => it.name.trim().toLowerCase() === OTHER_PHOTOS.toLowerCase();

/** The AI's photo numbers ("Photo 3", 3, "3") → real URLs. Numbers that
 *  don't exist, or repeat, are ignored. Numbers are 1-based. */
export function photoNumbersToUrls(nums: unknown, urls: string[]): string[] {
  if (!Array.isArray(nums)) return [];
  const out: string[] = [];
  for (const n of nums) {
    const m = typeof n === "number" ? n : typeof n === "string" ? Number((/\d+/.exec(n) || [""])[0]) : NaN;
    if (!Number.isInteger(m) || m < 1 || m > urls.length) continue;
    const u = urls[m - 1];
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/**
 * Show each photo once, under the item it fits best. When several items claim
 * a photo the worse condition wins (then the earlier item). The one exception:
 * a Fair / Poor / Damaged item that would be left with no photo at all keeps
 * one it shared. "Other photos" always loses a photo to a real item, and is
 * dropped once it is empty.
 */
export function assignPhotosOnce<T extends PhotoItem>(items: T[]): T[] {
  const rank = (it: T) => (isOther(it) ? -1 : sev(it.condition));
  const claimed = items.map((it) => Array.from(new Set(it.photos || [])));
  const owner = new Map<string, number>();
  claimed.forEach((urls, i) => urls.forEach((u) => {
    const cur = owner.get(u);
    if (cur === undefined || rank(items[i]) > rank(items[cur])) owner.set(u, i);
  }));
  const next = items.map((it, i) => ({ ...it, photos: claimed[i].filter((u) => owner.get(u) === i) }));
  next.forEach((it, i) => {
    if (it.photos.length || !claimed[i].length || isOther(it) || sev(it.condition) === 0) return;
    it.photos = [claimed[i][0]]; // shared, but better than a finding with no photo
  });
  return next.filter((it) => !(isOther(it) && it.photos.length === 0));
}

/** Any of `allUrls` that no item carries goes under "Other photos", so an
 *  upload can never drop out of the report. */
export function keepEveryPhoto<T extends PhotoItem>(items: T[], allUrls: string[]): PhotoItem[] {
  const placed = new Set(items.flatMap((it) => it.photos || []));
  const left = Array.from(new Set(allUrls)).filter((u) => !placed.has(u));
  if (!left.length) return items;
  const at = items.findIndex(isOther);
  if (at >= 0) return items.map((it, i) => (i === at ? { ...it, photos: [...it.photos, ...left] } : it));
  return [...items, { name: OTHER_PHOTOS, condition: "S", notes: "", photos: left }];
}

/** Everything a Voice Walk room needs, in order: map numbers, one home per
 *  photo, nothing lost. */
export function placeRoomPhotos(
  items: { name: string; condition: string; notes: string; photoNumbers?: unknown }[],
  urls: string[],
): PhotoItem[] {
  const mapped = items.map((it) => ({ name: it.name, condition: it.condition, notes: it.notes, photos: photoNumbersToUrls(it.photoNumbers, urls) }));
  return keepEveryPhoto(assignPhotosOnce(mapped), urls);
}
