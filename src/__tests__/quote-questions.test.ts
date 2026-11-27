import {
  applyAnswers, assumptionFor, parseQuestions, questionsRequestBody, readAssumptions, readQuestions,
  type QuoteQuestion,
} from "../lib/quote-questions";

const reply = (questions: unknown) => `Here you go:\n${JSON.stringify({ questions })}\n`;

describe("parseQuestions", () => {
  it("reads a normal reply, even with prose around the JSON", () => {
    const qs = parseQuestions(reply([
      { id: "q1", topic: "size", question: "About how many square feet of drywall?", options: [], assume: "Up to 32 sq ft of patching." },
      { id: "q2", topic: "materials", question: "Who supplies the vanity?", options: ["Us", "Customer"], assume: "Customer supplies the vanity." },
    ]));
    expect(qs).toHaveLength(2);
    expect(qs[1]).toEqual({ id: "q2", topic: "materials", question: "Who supplies the vanity?", options: ["Us", "Customer"], assume: "Customer supplies the vanity." });
  });

  it("returns [] for garbage, no JSON, or a missing list", () => {
    expect(parseQuestions("")).toEqual([]);
    expect(parseQuestions("no idea")).toEqual([]);
    expect(parseQuestions("{not json}")).toEqual([]);
    expect(parseQuestions(JSON.stringify({ items: [] }))).toEqual([]);
  });

  it("caps at 5, drops blank and duplicate questions, dedupes options, fixes bad topics and ids", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: "x", topic: "weird", question: `Question ${i}?`, options: ["A", "a", "B", "", "C", "D", "E", "F"] }));
    const qs = parseQuestions(reply([{ question: "  " }, { question: "Question 0?" }, ...many]));
    expect(qs).toHaveLength(5);
    expect(new Set(qs.map((q) => q.id)).size).toBe(5);
    expect(qs.every((q) => q.topic === "other")).toBe(true);
    expect(qs[1].options).toEqual(["A", "B", "C", "D", "E"]);
    expect(qs.map((q) => q.question)).toEqual(["Question 0?", "Question 1?", "Question 2?", "Question 3?", "Question 4?"]);
  });

  it("readQuestions applies the same rules to stored questions", () => {
    expect(readQuestions("nope")).toEqual([]);
    expect(readQuestions([{ id: "q1", question: "Haul away the old tub?", options: ["Yes", "No"] }])[0].options).toEqual(["Yes", "No"]);
  });
});

describe("applyAnswers", () => {
  const qs: QuoteQuestion[] = [
    { id: "q1", topic: "size", question: "How many doors?", options: [], assume: "" },
    { id: "q2", topic: "materials", question: "Who supplies the doors?", options: ["Us", "Customer"], assume: "Customer supplies the doors." },
    { id: "q3", topic: "haul_away", question: "Haul away the old doors?", options: ["Yes", "No"], assume: "Old doors left on site." },
  ];

  it("answers go into the description; skipped and unanswered become assumptions", () => {
    const r = applyAnswers("Replace interior doors", qs, [
      { id: "q1", answer: "6" },
      { id: "q2", answer: "Customer", skipped: true },
    ]);
    expect(r.answered).toEqual([{ question: "How many doors?", answer: "6" }]);
    expect(r.assumptions).toEqual(["Customer supplies the doors.", "Old doors left on site."]);
    expect(r.text).toContain("Replace interior doors");
    expect(r.text).toContain("How many doors? → 6");
    expect(r.text).toContain("ASSUMPTIONS");
    expect(r.text).toContain("- Old doors left on site.");
    // The description box keeps the answers, not the assumptions.
    expect(r.description).toContain("How many doors? → 6");
    expect(r.description).not.toContain("ASSUMPTIONS");
    expect(r.text.startsWith(r.description)).toBe(true);
  });

  it("a blank answer counts as skipped; a question with no assume gets a plain note", () => {
    const r = applyAnswers("x", qs.slice(0, 1), [{ id: "q1", answer: "   " }]);
    expect(r.assumptions).toEqual(["Not confirmed: How many doors."]);
    expect(assumptionFor(qs[0])).toBe("Not confirmed: How many doors.");
  });

  it("no questions = description unchanged", () => {
    expect(applyAnswers("  Fix the faucet ", [], [])).toEqual({ description: "Fix the faucet", text: "Fix the faucet", assumptions: [], answered: [] });
  });

  it("all answered = no assumptions section", () => {
    const r = applyAnswers("d", qs, [{ id: "q1", answer: "2" }, { id: "q2", answer: "Us" }, { id: "q3", answer: "Yes" }]);
    expect(r.assumptions).toEqual([]);
    expect(r.text).not.toContain("ASSUMPTIONS");
  });
});

describe("readAssumptions", () => {
  it("keeps clean unique strings, max 10, never throws", () => {
    expect(readAssumptions(undefined)).toEqual([]);
    expect(readAssumptions("x")).toEqual([]);
    expect(readAssumptions(["a", " a ", 3, "", "b"])).toEqual(["a", "b"]);
    expect(readAssumptions(Array.from({ length: 15 }, (_, i) => `s${i}`))).toHaveLength(10);
  });
});

describe("questionsRequestBody", () => {
  it("sends url + data photos as image blocks, then the text, on Sonnet 5.5", () => {
    const b = questionsRequestBody("Paint the bedroom", ["https://x/a.jpg", "data:image/png;base64,AAAA", "junk"]) as {
      model: string; messages: { content: Array<{ type: string; text?: string }> }[];
    };
    expect(b.model).toBe("claude-sonnet-5-5");
    const c = b.messages[0].content;
    expect(c.map((x) => x.type)).toEqual(["image", "image", "text"]);
    expect(c[2].text).toContain("Paint the bedroom");
    expect(c[2].text).toContain("2 photos");
  });
});
