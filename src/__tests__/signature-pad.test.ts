/** The customer's signature box on the quote page (found 2026-12-23 by signing
 *  test quotes in a browser). */
import fs from "fs";
import path from "path";
import { padPoint } from "@/lib/signature-pad";

const page = fs.readFileSync(path.join(process.cwd(), "src/app/status/page.tsx"), "utf8");

test("ink lands under the finger when the pad is wider than its drawing", () => {
  const rect = { left: 10, top: 20, width: 680, height: 100 };
  const pad = { width: 340, height: 100 };
  expect(padPoint(10, 20, rect, pad)).toEqual({ x: 0, y: 0 });
  // The far right used to come out at 680 on a 340-wide drawing: no ink at all.
  expect(padPoint(690, 120, rect, pad)).toEqual({ x: 340, y: 100 });
});
test("same size = same point", () => {
  expect(padPoint(110, 70, { left: 10, top: 20, width: 340, height: 100 }, { width: 340, height: 100 })).toEqual({ x: 100, y: 50 });
});
test("the signature page uses it", () => expect(page).toContain("padPoint("));
test("a drawn signature isn't blacked out: the darkening filter never sits on something with a background", () => {
  const styles = page.match(/style=\{\{[^}]*brightness\(0\)[^}]*\}\}/g) || [];
  expect(styles.length).toBeGreaterThan(0);
  for (const s of styles) expect(s).not.toContain("background");
});
