/**
 * The Fix-it helper resends the whole chat, photos included, with every
 * message. Vercel refuses a request over 4.5 MB, so keep the newest photos and
 * leave the oldest out, telling the AI they were there.
 */
const MAX_IMAGE_CHARS = 3_000_000;

export function fitChatImages<T extends { content: string; images?: string[] }>(messages: T[], max = MAX_IMAGE_CHARS): T[] {
  let left = max;
  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (!m.images?.length) continue;
    const kept: string[] = [];
    for (const img of m.images) {
      if (img.length > left) { left = 0; break; } // nothing older gets in either
      kept.push(img);
      left -= img.length;
    }
    const dropped = m.images.length - kept.length;
    if (dropped) out[i] = { ...m, images: kept, content: `${m.content}\n(${dropped} earlier photo${dropped === 1 ? "" : "s"} not resent)` };
  }
  return out;
}
