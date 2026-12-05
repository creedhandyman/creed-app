/**
 * The quote forms' hidden honeypot must not look like a field browser autofill
 * fills (2.0 sweep): Chrome filled name="company" from the customer's address
 * profile, botCheck saw a filled honeypot, and a real request was dropped with
 * "Got it." shown.
 */
import { readFileSync } from "fs";
import { join } from "path";

const AUTOFILL_WORDS = /company|organi[sz]ation|name|email|phone|tel|address|street|city|zip|postal|url|site|web/i;
const forms = ["website/src/components/QuoteForm.tsx", "src/app/lead/[slug]/page.tsx"];

test.each(forms)("%s honeypot name is autofill-proof", (file) => {
  const src = readFileSync(join(process.cwd(), file), "utf8");
  const hp = src.match(/<input tabIndex=\{-1\}[^>]*\bname="([^"]+)"/);
  expect(hp).not.toBeNull();
  expect(hp![1]).not.toMatch(AUTOFILL_WORDS);
});
