/**
 * 2.0 sweep: QuoteForge built the save from the job as the store had it when
 * the editor opened. If the customer signed meanwhile, the save wrote the old
 * status and blob back, undoing the approval. The save now re-reads the job.
 * The rule itself (an edit keeps the CURRENT status and accepted option) is
 * tested in quote-save.test.ts; this guards that QuoteForge feeds it fresh.
 */
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(__dirname, "..", "components", "screens", "QuoteForge.tsx"), "utf8");

test("QuoteForge re-reads the job before building the save", () => {
  const read = src.indexOf('await db.get<Job>("jobs", { id: editingId })');
  const build = src.indexOf("buildQuoteSave({");
  expect(read).toBeGreaterThan(-1);
  expect(read).toBeLessThan(build);
  expect(src).toContain("const prevJob = freshJob || storeJob;");
});
