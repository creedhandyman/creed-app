"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { LEADS, SITE } from "@/lib/site";

type FormState = "idle" | "sending" | "ok" | "err";

/**
 * Quote-request form. POSTs to the Creed app's public lead endpoint —
 * the submission lands as a "lead" job in the app and notifies the crew.
 * No photos here on purpose: the success/fallback copy tells people to
 * text photos to the shop number instead.
 */
export default function QuoteForm() {
  const [state, setState] = useState<FormState>("idle");
  const [error, setError] = useState("");
  const [textsOk, setTextsOk] = useState(false);
  // When the form appeared: the server drops anything sent faster than a
  // person could type it (the Creed app's lib/lead-spam.ts).
  const startedAt = useRef(Date.now());
  const captchaBox = useRef<HTMLDivElement>(null);
  const [captcha, setCaptcha] = useState("");
  const widgetId = useRef<string | null>(null);

  // Optional Cloudflare Turnstile (LEADS.turnstileSiteKey).
  useEffect(() => {
    const key = LEADS.turnstileSiteKey;
    if (!key || !captchaBox.current) return;
    type TS = { render: (el: HTMLElement, o: Record<string, unknown>) => string; reset?: (id?: string) => void };
    const w = window as unknown as { turnstile?: TS };
    const draw = () => {
      if (!w.turnstile || !captchaBox.current) return;
      widgetId.current = w.turnstile.render(captchaBox.current, {
        sitekey: key, theme: "dark",
        callback: (t: string) => setCaptcha(t),
        "expired-callback": () => setCaptcha(""),
      });
    };
    if (w.turnstile) { draw(); return; }
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = draw;
    document.head.appendChild(s);
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);

    if (LEADS.turnstileSiteKey && !captcha) {
      setError("Please complete the \"I'm not a robot\" check");
      setState("err");
      return;
    }

    const body = {
      slug: LEADS.slug,
      name: String(f.get("name") || "").trim(),
      phone: String(f.get("phone") || "").trim(),
      email: String(f.get("email") || "").trim(),
      street: String(f.get("street") || "").trim(),
      city: String(f.get("city") || "").trim(),
      state: "KS",
      description: String(f.get("description") || "").trim(),
      // Optional, unchecked by default — recorded on the lead as proof of
      // text-message consent (carriers require it for business texting).
      sms_consent: f.get("sms_consent") === "yes",
      sms_consent_text: (form.querySelector("#qf-sms")?.closest("label") as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() || "",
      // Spam checks: the honeypot (sent so the server decides), the form
      // timer and the optional Turnstile token.
      hp: String(f.get("hp_x91") || ""),
      started_at: startedAt.current,
      turnstile_token: captcha || undefined,
    };
    setTextsOk(body.sms_consent);

    setState("sending");
    setError("");
    try {
      const res = await fetch(LEADS.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}) as { error?: string });
      if (!res.ok) throw new Error(data?.error || "Something went wrong sending your request.");
      setState("ok");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong sending your request.");
      setState("err");
      // The token is single-use and the server has spent it: draw a new
      // check so the retry is not refused too.
      if (captcha) {
        setCaptcha("");
        const w = window as unknown as { turnstile?: { reset?: (id?: string) => void } };
        w.turnstile?.reset?.(widgetId.current || undefined);
      }
    }
  }

  if (state === "ok") {
    return (
      <div className="form-ok">
        <h3 className="h3" style={{ color: "var(--blue-lt)" }}>Got it. We&rsquo;ll call you back.</h3>
        <p style={{ fontSize: 16, lineHeight: 1.55, color: "var(--muted)", margin: "0 0 14px" }}>
          Your request is in — expect a call{textsOk ? " or text" : ""} within one business day.
          Photos help us quote faster: text them to{" "}
          <a href={SITE.phoneHref} style={{ whiteSpace: "nowrap" }}>{SITE.phone}</a>.
        </p>
        <p style={{ fontSize: 15, color: "var(--dim)", margin: 0 }}>
          Need it handled sooner? Call us directly.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate={false}>
      {state === "err" && (
        <div className="form-err" role="alert">
          {error} — or just call <a href={SITE.phoneHref}>{SITE.phone}</a>.
        </div>
      )}
      <div className="frow frow2">
        <div>
          <label className="flabel" htmlFor="qf-name">Name</label>
          <input className="field" id="qf-name" name="name" autoComplete="name" required />
        </div>
        <div>
          <label className="flabel" htmlFor="qf-phone">Phone</label>
          <input className="field" id="qf-phone" name="phone" type="tel" autoComplete="tel" required />
        </div>
      </div>
      <div className="frow frow2">
        <div>
          <label className="flabel" htmlFor="qf-email">Email (optional)</label>
          <input className="field" id="qf-email" name="email" type="email" autoComplete="email" />
        </div>
        <div>
          <label className="flabel" htmlFor="qf-city">City</label>
          <input className="field" id="qf-city" name="city" placeholder="Wichita" autoComplete="address-level2" />
        </div>
      </div>
      <div className="frow">
        <label className="flabel" htmlFor="qf-street">Street address (optional)</label>
        <input className="field" id="qf-street" name="street" autoComplete="street-address" />
      </div>
      <div className="frow">
        <label className="flabel" htmlFor="qf-desc">What needs fixing?</label>
        <textarea
          className="field"
          id="qf-desc"
          name="description"
          required
          placeholder="e.g. Kitchen faucet drips, and the disposal hums but won't spin."
        />
      </div>
      <div className="frow">
        <label className="fconsent" htmlFor="qf-sms">
          <input id="qf-sms" name="sms_consent" type="checkbox" value="yes" />
          <span>
            <b>(Optional)</b> Yes, send me text messages from {SITE.legalName} about my request:
            quote and appointment updates, customer-portal login links, and a review request after
            the job. Message frequency varies. Msg &amp; data rates may apply. Reply HELP for help,
            STOP to opt out. Consent is not a condition of purchase.{" "}
            <Link href="/privacy">Privacy Policy</Link> · <Link href="/sms-terms">Terms of Service</Link>
          </span>
        </label>
      </div>
      {/* Honeypot field — hidden from people, tempting to bots. The name must
          mean nothing to browser autofill: "company" got filled by Chrome's
          address autofill, and the real customer's request was dropped. */}
      <div style={{ position: "absolute", left: "-5000px" }} aria-hidden="true">
        <input tabIndex={-1} name="hp_x91" autoComplete="off" data-1p-ignore data-lpignore="true" />
      </div>
      {LEADS.turnstileSiteKey ? <div ref={captchaBox} style={{ margin: "4px 0 12px", minHeight: 65 }} /> : null}
      <div className="btn-row" style={{ alignItems: "center", gap: 18 }}>
        <button type="submit" className="btn btn-red" disabled={state === "sending"}>
          {state === "sending" ? "Sending…" : "Send it"}
        </button>
        <span style={{ fontSize: 14.5, color: "var(--dim)" }}>
          Photos? Text them to {SITE.phone} after you send.
        </span>
      </div>
    </form>
  );
}
