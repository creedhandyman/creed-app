/**
 * Quote accuracy pass (2.0, 2026-12-05): the AI's drafts were compared with
 * the quotes the owner actually sent. These guards keep the calibrated
 * benchmarks and the sharper question rules in the prompts.
 */
jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
import { AI_SYSTEM_PROMPT_BASE } from "@/lib/parser";
import { QUESTIONS_SYSTEM_PROMPT, MAX_QUESTIONS } from "@/lib/quote-questions";

describe("quote prompt carries the owner-calibrated benchmarks", () => {
  it.each([
    ["small-job travel line", /under one day, ONE combined "Travel, prep and cleanup" line of 0\.5h/],
    ["travel per day on site", /0\.5h PER DAY ON SITE/],
    ["dump run", /1\.5h for one truckload/],
    ["tile surround", /16-20h total/],
    ["labor-only consumables", /\$25-50/],
    ["touch-up minimum", /Touch-up paint \(spot repairs, one room\): 2-3h/],
  ])("%s", (_name, re) => expect(AI_SYSTEM_PROMPT_BASE).toMatch(re));
});

describe("clarifying questions stay a short, price-first step", () => {
  it("asks the biggest price swing first, with scope-boundary and range questions", () => {
    expect(QUESTIONS_SYSTEM_PROMPT).toMatch(/BIGGEST price swing first/);
    expect(QUESTIONS_SYSTEM_PROMPT).toMatch(/SCOPE BOUNDARY/);
    expect(QUESTIONS_SYSTEM_PROMPT).toMatch(/RANGES THAT CHANGE HOURS/);
    expect(MAX_QUESTIONS).toBe(5);
  });
});
