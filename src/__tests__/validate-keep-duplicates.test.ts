/**
 * 2.0 sweep: validateQuote's duplicate removal (meant for two AI batches
 * writing the same line) ran on saved quotes and on manual adds, so a second
 * identical line the owner added on purpose vanished.
 */
jest.mock("@/lib/supabase", () => ({ supabase: {}, db: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));

import { validateQuote } from "@/lib/parser";
import { readFileSync } from "fs";
import { join } from "path";

const line = (id: string) => ({ id, detail: "Replace GFCI outlet", comment: "", condition: "P", laborHrs: 0.5, materials: [{ n: "GFCI outlet", c: 22 }] });
const rooms = [{ name: "Electrical", items: [line("a"), line("b")] }] as never;

describe("validateQuote keepDuplicates", () => {
  it("AI output still loses an exact duplicate", () => {
    expect(validateQuote(rooms, { skipCaps: true })[0].items).toHaveLength(1);
  });
  it("reviewed lines keep both copies", () => {
    expect(validateQuote(rooms, { skipCaps: true, keepDuplicates: true })[0].items).toHaveLength(2);
  });
  it("QuoteForge keeps duplicates on reload and on a manual add", () => {
    const src = readFileSync(join(__dirname, "..", "components", "screens", "QuoteForge.tsx"), "utf8");
    expect(src).toContain("validateQuote(readTierRooms<Room>(data), { skipCaps: true, keepDuplicates: true })");
    expect(src).toContain("validateQuote(merged, { skipCaps: true, keepDuplicates: true })");
  });
});
