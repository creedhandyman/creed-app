/**
 * 2.0 sweep, public lead forms.
 * - WorkOrderForm (the /s/[slug] and /site pages) sent no Turnstile token,
 *   honeypot or start time, so once Turnstile was configured /api/leads
 *   refused every work order and the visitor only saw "Failed to submit".
 * - A Turnstile token is single-use. After a failed send (rate limit, a
 *   server error) every form re-sent the spent token, so the retry was
 *   refused too. Each form now draws a fresh check after a failure.
 * Source guards: these forms are not unit-rendered.
 */
import { readFileSync } from "fs";
import { join } from "path";

const root = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("WorkOrderForm sends the lead spam checks", () => {
  const src = read("src/components/WorkOrderForm.tsx");
  it("sends hp, started_at and turnstile_token", () => {
    expect(src).toContain("hp,");
    expect(src).toContain("started_at: startedAt.current");
    expect(src).toContain("turnstile_token: captcha || undefined");
    expect(src).toContain('name="hp_x91"');
    expect(src).toContain("<Turnstile key={captchaKey} onToken={onCaptcha} />");
  });
  it("shows the server's reason instead of a generic toast", () => {
    expect(src).toContain('role="alert"');
    expect(src).not.toContain("showToast");
  });
});

describe("a failed send draws a fresh Turnstile check", () => {
  it("app lead page remounts the widget", () => {
    const src = read("src/app/lead/[slug]/page.tsx");
    expect(src).toContain("<Turnstile key={captchaKey} onToken={onCaptcha} />");
    expect(src.match(/freshCaptcha\(\);/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it("WorkOrderForm remounts the widget on both failure paths", () => {
    expect(read("src/components/WorkOrderForm.tsx").match(/freshCaptcha\(\);/g)?.length).toBe(2);
  });
  it("marketing site QuoteForm resets the widget", () => {
    const src = read("website/src/components/QuoteForm.tsx");
    expect(src).toContain("widgetId.current = w.turnstile.render(");
    expect(src).toContain("w.turnstile?.reset?.(widgetId.current || undefined)");
  });
});
