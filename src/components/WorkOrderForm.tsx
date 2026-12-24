"use client";
import { useCallback, useRef, useState } from "react";
import Turnstile, { TURNSTILE_SITE_KEY } from "@/components/Turnstile";

interface Props {
  /** The business's web address name (site_slug); the lead route finds the
   *  business from it server-side. */
  slug: string;
  primaryColor: string;
}

export default function WorkOrderForm({ slug, primaryColor: pc }: Props) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [description, setDescription] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  // Same spam checks as the /lead page (lib/lead-spam.ts + lead-guard): when
  // the form appeared, a honeypot, and Turnstile when it is configured.
  // Without the token /api/leads refused every work order once Turnstile was
  // turned on (2.0 sweep).
  const startedAt = useRef(Date.now());
  const [hp, setHp] = useState("");
  const [captcha, setCaptcha] = useState("");
  const onCaptcha = useCallback((tok: string) => setCaptcha(tok), []);
  const [captchaKey, setCaptchaKey] = useState(0);
  const freshCaptcha = () => { setCaptcha(""); setCaptchaKey((k) => k + 1); };

  const ready = !!(name.trim() && phone.trim() && description.trim());

  // Goes through the public lead route (service role, org resolved from the
  // slug) so the request becomes a real lead with an alert. It used to write
  // a referrals row straight from the browser, which never saved for
  // signed-out visitors.
  const submit = async () => {
    if (!ready) return;
    if (TURNSTILE_SITE_KEY && !captcha) { setError("Please complete the \"I'm not a robot\" check."); return; }
    if (sending.current) return;
    sending.current = true;
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          name: name.trim(),
          phone: phone.trim(),
          street: address.trim(),
          description: description.trim(),
          hp,
          started_at: startedAt.current,
          turnstile_token: captcha || undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const why = (data as { error?: string })?.error;
        setError(res.status < 500 && why ? why : "Your request didn't go through. Please try again, or call us directly.");
        freshCaptcha();
      } else setSubmitted(true);
    } catch (e) {
      console.error(e);
      setError("We couldn't tell if that went through. Check your signal and tap Submit again. It won't be sent twice.");
      freshCaptcha();
    }
    sending.current = false;
    setSubmitting(false);
  };

  if (submitted) {
    return (
      <div style={{ padding: "30px 0", borderTop: "1px solid #1e1e2e", textAlign: "center" }}>
        <div style={{ fontSize: 48, marginBottom: 12 }}>✅</div>
        <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", marginBottom: 8 }}>
          Request Received!
        </h2>
        <p style={{ color: "#888", fontSize: 16 }}>We&apos;ll be in touch shortly with a quote.</p>
      </div>
    );
  }

  return (
    <div style={{ padding: "30px 0", borderTop: "1px solid #1e1e2e" }}>
      <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: pc, textTransform: "uppercase", textAlign: "center", marginBottom: 20 }}>
        Request a Quote
      </h2>
      <div style={{ maxWidth: 500, margin: "0 auto" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name *" aria-label="Your name"
            style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid #1e1e2e", background: "#12121a", color: "#e2e2e8", fontSize: 16 }}
          />
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Phone number *" aria-label="Phone number"
            style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid #1e1e2e", background: "#12121a", color: "#e2e2e8", fontSize: 16 }}
          />
        </div>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Property address" aria-label="Property address"
          style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #1e1e2e", background: "#12121a", color: "#e2e2e8", fontSize: 16, marginBottom: 10 }}
        />
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Describe the work you need done *" aria-label="Describe the work you need done"
          style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #1e1e2e", background: "#12121a", color: "#e2e2e8", fontSize: 16, height: 90, resize: "vertical", marginBottom: 10 }}
        />
        {/* Honeypot: hidden from people (and screen readers), filled by bots. */}
        <div aria-hidden="true" style={{ position: "absolute", left: -5000, width: 1, height: 1, overflow: "hidden" }}>
          <label>Leave this empty<input tabIndex={-1} autoComplete="off" data-1p-ignore data-lpignore="true" name="hp_x91" value={hp} onChange={(e) => setHp(e.target.value)} /></label>
        </div>
        <Turnstile key={captchaKey} onToken={onCaptcha} />
        {error && (
          <div role="alert" style={{ background: "#3a0d0d", border: "1px solid #C00000", borderRadius: 8, padding: "8px 10px", marginBottom: 10, fontSize: 14, color: "#ff8888" }}>{error}</div>
        )}
        <button
          onClick={submit}
          disabled={submitting || !ready}
          style={{
            width: "100%", padding: "12px", borderRadius: 8, fontSize: 18,
            fontFamily: "Oswald, sans-serif", textTransform: "uppercase",
            background: !ready ? "#333" : pc,
            color: "#fff", border: "none", cursor: submitting ? "wait" : "pointer",
            opacity: !ready ? 0.5 : 1,
          }}
        >
          {submitting ? "Submitting..." : "📋 Submit Work Order"}
        </button>
        <p style={{ textAlign: "center", color: "#8f8f9e", fontSize: 14, marginTop: 8 }}>
          We&apos;ll review your request and send you a detailed quote
        </p>
      </div>
    </div>
  );
}
