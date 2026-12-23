/**
 * Every voice recording in the app starts here. A recording is uploaded whole
 * to /api/transcribe, and Vercel refuses an upload over 4.5 MB. At the
 * browser's own quality (often 128 kbit/s) that is under five minutes of
 * talking; at this one it is about 18, and speech is still clear.
 */
const VOICE_BITS_PER_SECOND = 32_000;

export function voiceRecorder(stream: MediaStream, mimeType?: string): MediaRecorder {
  return new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_BITS_PER_SECOND });
}
