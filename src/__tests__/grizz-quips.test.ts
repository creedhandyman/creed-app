import fs from "fs";
import path from "path";
import { t, setLang } from "@/lib/i18n";

// The tappable bear picks `grizz.quipN` / `grizz.annoyedN` by number, so the
// counts in Grizz.tsx must match the lines that exist, in both languages.
test("every Grizz one-liner the bear can pick exists in English and Spanish", () => {
  const src = fs.readFileSync(path.join(__dirname, "../components/Grizz.tsx"), "utf8");
  const quips = Number(/const QUIPS = (\d+);/.exec(src)?.[1]);
  const annoyed = Number(/const ANNOYED = (\d+);/.exec(src)?.[1]);
  expect(quips).toBeGreaterThan(0);
  expect(annoyed).toBeGreaterThan(0);
  (globalThis as { localStorage?: unknown }).localStorage = { setItem() {}, getItem() { return null; } };
  for (const lang of ["en", "es"] as const) {
    setLang(lang);
    const seen = new Set<string>();
    const keys = [
      ...Array.from({ length: quips }, (_, i) => `grizz.quip${i + 1}`),
      ...Array.from({ length: annoyed }, (_, i) => `grizz.annoyed${i + 1}`),
    ];
    for (const key of keys) {
      const line = t(key);
      expect(line).not.toBe(key);
      expect(seen.has(line)).toBe(false);
      seen.add(line);
    }
    // No line past the counts (it would never be shown).
    expect(t(`grizz.quip${quips + 1}`)).toBe(`grizz.quip${quips + 1}`);
    expect(t(`grizz.annoyed${annoyed + 1}`)).toBe(`grizz.annoyed${annoyed + 1}`);
  }
  setLang("en");
});
