/**
 * Make a customer's photo small enough to send: longest side 1200px, JPEG.
 * Throws when the phone can't open the picture, so the page can say so. (The
 * quote form used to wait forever on one, with its Send button switched off.)
 */
export const PHOTO_UNREADABLE = "That photo couldn't be opened. Try a different one, or send your request without it.";
export const PHOTO_NOT_SENT = "That photo didn't upload. Check your signal and add it again, or send your request without it.";

export async function shrinkPhoto(file: File, max = 1200): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("unreadable photo"));
      img.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((res) => canvas.toBlob((b) => res(b || file), "image/jpeg", 0.7));
  } finally {
    URL.revokeObjectURL(url);
  }
}
