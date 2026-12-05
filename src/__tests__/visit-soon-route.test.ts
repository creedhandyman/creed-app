/**
 * Regression guard (2.0 sweep): time_entries.start_time is text like
 * "09:15 AM", so the reminder route's "already clocked in" read must not
 * compare it to an ISO timestamp (that matched no rows, so clocked-in crew
 * were still reminded). It reads open shifts by end_time instead.
 */
import { readFileSync } from "fs";
import { join } from "path";

test("visit-soon finds open shifts by end_time, not by start_time vs ISO", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/notify/visit-soon/route.ts"), "utf8");
  const q = src.slice(src.indexOf('from("time_entries")'), src.indexOf('from("time_entries")') + 300);
  expect(q).not.toMatch(/gte\("start_time"/);
  expect(q).toMatch(/end_time\.is\.null/);
});
