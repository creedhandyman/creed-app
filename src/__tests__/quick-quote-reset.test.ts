/**
 * Regression guard (2.0 sweep): leaving / starting a Quick Quote must clear
 * the last quote's clarifying questions, skipped-question assumptions and
 * house facts, or they print on the next customer's quote.
 */
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(process.cwd(), "src/components/screens/QuoteForge.tsx"), "utf8");

test("resetQuickAnswers clears questions, assumptions and job facts", () => {
  const body = src.slice(src.indexOf("const resetQuickAnswers"), src.indexOf("const resetQuickAnswers") + 120);
  for (const call of ["setClarify(null)", "setAssumptions([])", "setJobFacts({})"]) expect(body).toContain(call);
});

test("exitQuick and the Quick Quote card both call it", () => {
  const exit = src.slice(src.indexOf("const exitQuick"), src.indexOf("const exitBuilding"));
  expect(exit).toContain("resetQuickAnswers()");
  expect(src).toContain('onClick={() => { resetQuickAnswers(); setMode("quick"); }}');
});
