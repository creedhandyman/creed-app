/**
 * What the phone sends to our own server (2026-12-23). Vercel refuses a request
 * over 4.5 MB before our code runs, so the app has to stay under it by itself.
 */
import fs from "fs";
import path from "path";
import { voiceRecorder } from "@/lib/voice-recorder";
import { fitChatImages } from "@/lib/chat-images";

const VERCEL_BODY = 4_500_000;
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), "src", f), "utf8");

describe("voice recordings", () => {
  const made: { mimeType?: string; audioBitsPerSecond?: number }[] = [];
  beforeEach(() => {
    made.length = 0;
    (globalThis as Record<string, unknown>).MediaRecorder = class { constructor(_s: unknown, o: object) { made.push(o); } };
  });
  afterEach(() => { delete (globalThis as Record<string, unknown>).MediaRecorder; });
  test("a 15 minute walk-through fits in one upload", () => {
    voiceRecorder({} as MediaStream, "audio/webm");
    expect(made[0].mimeType).toBe("audio/webm");
    expect(made[0].audioBitsPerSecond).toBeGreaterThanOrEqual(24_000); // still clear speech
    expect((made[0].audioBitsPerSecond! / 8) * 15 * 60).toBeLessThan(VERCEL_BODY);
  });
  test("every recorder in the app is made this way", () => {
    for (const f of ["components/VoiceWalk.tsx", "components/GrizzChat.tsx"]) expect(src(f)).not.toMatch(/new MediaRecorder\(/);
  });
});

describe("photo chat (Fix-it helper)", () => {
  const photo = (n: number) => `data:image/jpeg;base64,${String(n).repeat(400_000)}`;
  const chat = [1, 2, 3, 4].map((n) => ({ role: "user" as const, content: `message ${n}`, images: [photo(n), photo(n), photo(n)] }));
  test("a long chat full of photos still fits, newest photos first, no words lost", () => {
    expect(JSON.stringify(chat).length).toBeGreaterThan(VERCEL_BODY);
    const out = fitChatImages(chat);
    expect(JSON.stringify(out).length).toBeLessThan(VERCEL_BODY);
    expect(out[3].images).toHaveLength(3);
    expect(out[0].images).toHaveLength(0);
    expect(out.map((m) => m.content.split("\n")[0])).toEqual(chat.map((m) => m.content));
    expect(out[0].content).toMatch(/3 earlier photos/);
  });
  test("a normal chat is sent as it is", () => {
    const small = [{ role: "user" as const, content: "hi", images: ["data:image/jpeg;base64,abc"] }, { role: "assistant" as const, content: "ok" }];
    expect(fitChatImages(small)).toEqual(small);
  });
});
