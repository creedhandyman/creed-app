"use client";
import { useState } from "react";
import { useStore } from "@/lib/store";
import { db } from "@/lib/supabase";
import type { Organization, Profile } from "@/lib/types";
import { Icon } from "./Icon";
import Grizz from "./Grizz";
import { TRADE_IDS, tradeConfig, tradePatch, tradeName, tradeStarterItems, tradeUnits } from "@/lib/trades";
import { JOIN_CODE_KEY, PROMO_CODE_KEY } from "@/lib/signup-helpers";
import { applyPromoCode } from "@/lib/promo-codes";
import { getLang, setLang, t } from "@/lib/i18n";
import { pixelEvent } from "@/lib/meta-pixel";
import { usd } from "@/lib/money";

/**
 * Fast onboarding led by Grizz, the handyman-bear mascot. Owners: 1 business
 * basics (name · phone · city) → 2 trade + labor rate → 3 done. Nothing is
 * written until the owner taps "Create my business" on step 2, so Back works
 * and there is no half-created state. Joiners: paste code → done (2 screens).
 *
 * Everything else (logo, Stripe, crew, quote terms) lives in the dashboard's
 * "Get set up" checklist, which deep-links each task — so nobody has to
 * finish settings before they can use the app.
 *
 * The store flip (setOrg/setUser, which unmounts onboarding into the app) is
 * deferred to the final step so the "you're set" screen can show.
 */

const TOTAL_CREATE = 3;
const TOTAL_JOIN = 2;


/** URL-safe slug from a business name, made unique against existing orgs
 *  (organizations are publicly readable). "" if nothing usable — the owner
 *  can still set one later in Ops → Settings. */
async function freeSlug(name: string): Promise<string> {
  const base = name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "");
  if (base.length < 3) return "";
  for (let n = 1; n <= 20; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    try {
      const taken = await db.get<Organization>("org_public", { site_slug: candidate }, { strict: true });
      if (!taken.length) return candidate;
    } catch {
      return ""; // can't check → leave it unset rather than risk a clash
    }
  }
  return "";
}

export default function Onboarding() {
  const user = useStore((s) => s.user)!;
  const setUser = useStore((s) => s.setUser);
  const setOrg = useStore((s) => s.setOrg);

  // ── Setup form (Step 1) — same inputs the bare form collected, trimmed to
  // the essentials the mockup shows. Name required; phone/city optional.
  // An invite link (/signin?join=<code>) stashes the code before signup;
  // pick it up so the crew member lands on "Join a team", code filled in.
  const [pendingJoin] = useState(() => {
    try { return localStorage.getItem(JOIN_CODE_KEY) || ""; } catch { return ""; }
  });
  const [mode, setMode] = useState<"create" | "join">(pendingJoin ? "join" : "create");
  const [bizName, setBizName] = useState("");
  const [phone, setPhone] = useState("");
  const [city, setCity] = useState("");
  const [inviteCode, setInviteCode] = useState(pendingJoin);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  // Primary trade chosen on step 2 (create flow only). Defaults to handyman
  // so the multi-trade behavior is unchanged if the user skips the pick.
  const [selectedTrade, setSelectedTrade] = useState("handyman");
  // Hourly labor rate — the number every quote is built on. "" = untouched
  // (the trade's default applies).
  const [rateDraft, setRateDraft] = useState("");

  // ── Steps: 0 business/join · 1 trade + rate (create only) · 2 done.
  // createdBiz holds the freshly inserted rows so the done screen keeps
  // rendering; finish() applies them to the store to enter the app.
  const [stepIdx, setStepIdx] = useState(0);
  const [createdBiz, setCreatedBiz] = useState<{ org: Organization; profile: Profile } | null>(null);
  // Result of the promo code typed on Create account (applied once the org exists).
  const [promoNote, setPromoNote] = useState<{ ok: boolean; text: string } | null>(null);
  const created = createdBiz !== null;

  // The owner's own rate wins over the trade default — on the org's
  // default_rate AND on the trade's clean-match bucket tradePatch seeded.
  const withRate = <P extends { default_rate: number; trade_rates?: string }>(patch: P): P => {
    const r = parseFloat(rateDraft);
    if (!(r > 0)) return patch;
    const out = { ...patch, default_rate: r };
    if (patch.trade_rates) {
      try {
        const rates = JSON.parse(patch.trade_rates) as Record<string, number>;
        const seeded = Object.keys(rates).find((k) => rates[k] === patch.default_rate);
        if (seeded) { rates[seeded] = r; out.trade_rates = JSON.stringify(rates); }
      } catch { /* keep as-is */ }
    }
    return out;
  };

  // Step 0 → 1: just validate; nothing is written yet.
  const nextFromBasics = () => {
    if (!bizName.trim()) { setErr(t("ob.errName")); return; }
    setErr("");
    setStepIdx(1);
  };

  // Step 1: ONE insert with the trade + rate already applied.
  const createBusiness = async () => {
    if (!bizName.trim()) { setErr(t("ob.errName")); setStepIdx(0); return; }
    setSaving(true);
    setErr("");
    try {
      const tp = withRate(tradePatch(selectedTrade));
      const orgResult = await db.post<Organization>("organizations", {
        name: bizName.trim(),
        // Web link for the business card / lead form (/s/<slug>) — made from
        // the name so there's no "pick a URL slug" step. Editable later in
        // Ops → Settings.
        site_slug: await freeSlug(bizName),
        phone,
        email: user.email,
        license_num: "",
        address: city,
        ...tp,
        trial_start: new Date().toISOString(),
        subscription_status: "trial",
      });
      if (!orgResult?.length) { setErr(t("ob.errCreate")); setSaving(false); return; }
      const org = orgResult[0];

      const profileResult = await db.post<Profile>("profiles", {
        id: user.id,
        email: user.email,
        name: user.name,
        role: "owner",
        rate: 55,
        start_date: new Date().toISOString().split("T")[0],
        emp_num: "001",
        org_id: org.id,
      });
      if (!profileResult?.length) { setErr(t("ob.errProfile")); setSaving(false); return; }

      // Ad measurement: a new business started its free trial (Meta Pixel).
      pixelEvent("StartTrial", { value: 0, currency: "USD" });
      let newOrg: Organization = { ...org, ...tp };
      let promoCode = "";
      try { promoCode = localStorage.getItem(PROMO_CODE_KEY) || ""; } catch { /* */ }
      if (promoCode) {
        const r = await applyPromoCode(org.id, promoCode);
        try { localStorage.removeItem(PROMO_CODE_KEY); } catch { /* */ }
        if (r.ok) {
          if (r.freeUntil) newOrg = { ...newOrg, trial_ends_at: r.freeUntil };
          setPromoNote({ ok: true, text: r.freeUntil ? `Promo ${promoCode} applied — free until ${new Date(r.freeUntil).toLocaleDateString()}` : `Promo ${promoCode} applied` });
        } else {
          setPromoNote({ ok: false, text: `Promo ${promoCode}: ${r.reason || "not applied"}. You can try it again in Operations → Billing.` });
        }
      }
      setCreatedBiz({ org: newOrg, profile: profileResult[0] });
      setSaving(false);
      setStepIdx(2);
    } catch (e) {
      setErr(t("ob.errGeneric"));
      console.error(e);
      setSaving(false);
    }
  };

  const joinBusiness = async () => {
    // Accept the bare code OR the whole invite link pasted in.
    const raw = inviteCode.trim();
    const fromLink = raw.match(/[?&]join=([^&\s]+)/)?.[1];
    const code = (fromLink ? decodeURIComponent(fromLink) : raw).trim();
    if (!code) { setErr(t("ob.inviteCodePh")); return; }
    // A malformed code would hit the DB as a bad uuid and toast a raw
    // Postgres error — catch it here in plain words.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(code)) {
      setErr(t("ob.joinError"));
      return;
    }
    setSaving(true);
    setErr("");
    try {
      const orgs = await db.get<Organization>("org_public", { id: code });
      if (!orgs.length) { setErr(t("ob.joinError")); setSaving(false); return; }
      const org = orgs[0];

      const profileResult = await db.post<Profile>("profiles", {
        id: user.id,
        email: user.email,
        name: user.name,
        role: "tech",
        // Pay rate is set by the owner (Ops → Team) — NOT the business's billing
        // rate, which would quietly pay a new tech $55+/hr. 0 shows as "No
        // rate" in Payroll and auto payroll skips them until it's set.
        rate: 0,
        start_date: new Date().toISOString().split("T")[0],
        emp_num: String(Math.floor(Math.random() * 900) + 100),
        org_id: org.id,
      });
      if (!profileResult?.length) { setErr(t("ob.joinFailed")); setSaving(false); return; }

      try { localStorage.removeItem(JOIN_CODE_KEY); localStorage.removeItem(PROMO_CODE_KEY); } catch { /* */ }
      setCreatedBiz({ org, profile: profileResult[0] });
      setSaving(false);
      setStepIdx(2); // skip the trade picker — joiners inherit the org's trade
    } catch (e) {
      setErr(t("ob.somethingWrong"));
      console.error(e);
      setSaving(false);
    }
  };

  // Apply the created rows to the store → the no-org gate now sees an org and
  // renders the app. Never enter the app without having created/joined.
  // "Start my first quote" lands a new owner on the Quote tab (AppShell reads
  // c_start_page once) — set BEFORE the store flip mounts the app.
  const finish = () => {
    if (!createdBiz) { setStepIdx(0); return; }
    if (mode === "create") { try { sessionStorage.setItem("c_start_page", "qf"); } catch { /* */ } }
    setOrg(createdBiz.org);
    setUser(createdBiz.profile);
  };

  // Once created, can't walk back into setup (avoids a double-insert).
  const minStep = created ? 2 : 0;
  const back = () => setStepIdx((i) => Math.max(minStep, i - 1));
  const onPrimary = () => {
    if (saving) return;
    if (stepIdx === 0) return mode === "create" ? nextFromBasics() : joinBusiness();
    if (stepIdx === 1) return createBusiness();
    return finish();
  };

  const primaryLabel =
    stepIdx === 0 ? (saving ? t("ob.joining") : mode === "create" ? t("ob.continue") : t("ob.joinTeam"))
    : stepIdx === 1 ? (saving ? t("ob.creating") : t("ob.createBiz"))
    : mode === "join" ? t("ob.done") : t("ob.startQuote");

  const total = mode === "join" ? TOTAL_JOIN : TOTAL_CREATE;
  // Joiners jump 0 → 2, so show their progress as 1 of 2, 2 of 2.
  const progressIdx = mode === "join" && stepIdx === 2 ? 1 : stepIdx;
  const trade = tradeConfig(selectedTrade); // live preview on the step-2 picker

  return (
    <div style={{ minHeight: "100dvh", background: "radial-gradient(900px 520px at 50% -6%,#13284c 0%,#0a0a0f 60%)", display: "flex", justifyContent: "center", color: "#f1f2f6" }}>
      <style>{OB_CSS}</style>
      <div style={{ width: "100%", maxWidth: 430, display: "flex", flexDirection: "column" }}>

        {/* Language */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", minHeight: 18, padding: "13px 22px 0" }}>
          {/* App language — picked here so a Spanish-speaking crew member
              lands in Spanish (defaults to the phone's language). */}
          <span style={{ display: "inline-flex", gap: 4, fontSize: 12 }}>
            {(["en", "es"] as const).map((l) => (
              <span key={l} onClick={() => { setLang(l); window.location.reload(); }}
                style={{ cursor: "pointer", padding: "2px 7px", borderRadius: 6, color: getLang() === l ? "#fff" : "#666", background: getLang() === l ? "rgba(46,117,182,.5)" : "transparent" }}>
                {l === "en" ? t("ob.langEn") : t("ob.langEs")}
              </span>
            ))}
          </span>
        </div>

        {/* Progress */}
        <div style={{ display: "flex", gap: 5, padding: "8px 22px 6px" }}>
          {Array.from({ length: total }).map((_, i) => (
            <span key={i} className={"ob-pi" + (i <= progressIdx ? " on" : "")} />
          ))}
        </div>

        {/* Body — only the active step is mounted, keyed so animations replay. */}
        <div style={{ flex: 1, display: "flex", overflowY: "auto" }}>
          <div key={stepIdx} className="ob-step" style={{ flex: 1, display: "flex", flexDirection: "column", width: "100%", padding: "6px 24px 0" }}>

            {/* 0 — BASICS / JOIN */}
            {stepIdx === 0 && (
              <>
                <Grizz pose="point" size={118} chatty style={{ margin: "2px auto 0", display: "block" }} />
                <div className="ob-speech">
                  <div className="ob-who">Grizz</div>
                  <p>{mode === "create"
                    ? t("ob.speechCreate")
                    : pendingJoin
                      ? t("ob.joinSpeechFilled")
                      : `${t("ob.joinSpeech")} ${t("ob.bossHint")}`}</p>
                </div>

                <div className="ob-toggle">
                  <button className={mode === "create" ? "on" : ""} onClick={() => { setMode("create"); setErr(""); }}>{t("ob.tabCreate")}</button>
                  <button className={mode === "join" ? "on" : ""} onClick={() => { setMode("join"); setErr(""); }}>{t("ob.tabJoin")}</button>
                </div>

                {mode === "create" ? (
                  <>
                    <div className="ob-field">
                      <label>{t("ob.bizName")}</label>
                      <input value={bizName} onChange={(e) => setBizName(e.target.value)} placeholder={t("ob.bizNamePh")} />
                    </div>
                    <div className="ob-field">
                      <label>{t("ob.phone")} <span className="ob-opt">{t("ob.optional")}</span></label>
                      <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(555) 123-4567" inputMode="tel" />
                    </div>
                    <div className="ob-field">
                      <label>{t("ob.city")} <span className="ob-opt">{t("ob.optional")}</span></label>
                      <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Wichita, KS" />
                    </div>
                  </>
                ) : (
                  <div className="ob-field">
                    <label>{t("ob.inviteCode")}</label>
                    <input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} placeholder={t("ob.inviteCodePh")} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                  </div>
                )}

                {err && <div style={{ color: "#ff8888", fontSize: 13, marginTop: 10, textAlign: "center" }}>{err}</div>}
              </>
            )}

            {/* 1 — TRADE + RATE (create flow only) */}
            {stepIdx === 1 && (
              <>
                <Grizz pose="point" size={92} chatty style={{ margin: "2px auto 0", display: "block" }} />
                <div className="ob-speech">
                  <div className="ob-who">Grizz</div>
                  <p>{getLang() === "es" ? t(`ob.grizz.${selectedTrade}`) : trade.grizzLine}</p>
                </div>

                <h2 className="ob-h2" style={{ fontSize: 19, textAlign: "left", marginTop: 14 }}>{t("ob.whatTrade")}</h2>
                <div style={{ fontSize: 12.5, color: "#9a9aa8", marginTop: 2, marginBottom: 10 }}>
                  {t("ob.tradeSub")}
                </div>

                <div className="ob-trades">
                  {TRADE_IDS.map((id) => {
                    const tc = tradeConfig(id);
                    return (
                      <button
                        key={id}
                        type="button"
                        className={"ob-tile" + (selectedTrade === id ? " on" : "")}
                        onClick={() => setSelectedTrade(id)}
                      >
                        <span className="ic"><Icon name={tc.icon} size={18} color="#7fb6ff" /></span>
                        <span className="nm">{tradeName(id)}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="ob-field" style={{ marginTop: 12 }}>
                  <label>{t("ob.hourlyRate")}</label>
                  <input
                    value={rateDraft}
                    onChange={(e) => setRateDraft(e.target.value.replace(/[^0-9.]/g, ""))}
                    placeholder={t("ob.ratePh").replace("{rate}", usd(trade.defaultRate)).replace("{trade}", tradeName(selectedTrade).toLowerCase())}
                    inputMode="decimal"
                  />
                  <div style={{ fontSize: 11.5, color: "#8b8b99", marginTop: 4 }}>
                    {t("ob.rateHint")}
                  </div>
                </div>

                <div className="ob-tpreview">
                  <div className="ob-who" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Icon name="sparkle" size={13} color="#7fb6ff" /> {t("ob.setUp")}
                  </div>
                  <div className="ob-chips">
                    <span className="ob-chip">{t("ob.rate")} <b>{usd(parseFloat(rateDraft) > 0 ? parseFloat(rateDraft) : trade.defaultRate)}/hr</b></span>
                    <span className="ob-chip">{t("ob.units")} <b>{tradeUnits(selectedTrade)}</b></span>
                    <span className="ob-chip">{t("ob.checklist").replace("{trade}", tradeName(selectedTrade))} <b>✓</b></span>
                  </div>
                  <div className="ob-starter">
                    {tradeStarterItems(selectedTrade).map((it) => (
                      <div className="it" key={it}><span className="d" />{it}</div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* 2 — DONE */}
            {stepIdx === 2 && (
              <>
                <Grizz pose="cheer" bob chatty style={{ margin: "2px auto 0", display: "block" }} />
                {[
                  { bx: "-70px", by: "90px", c: "#ffd76b" },
                  { bx: "60px", by: "80px", c: "#9d4edd" },
                  { bx: "-40px", by: "120px", c: "#3ee08f" },
                  { bx: "80px", by: "120px", c: "#7fb6ff" },
                  { bx: "0px", by: "70px", c: "#ff8aa8" },
                ].map((b, i) => (
                  <span key={i} className="ob-burst" style={{ ["--bx"]: b.bx, ["--by"]: b.by, background: b.c } as React.CSSProperties} />
                ))}
                <div className="ob-speech">
                  <div className="ob-who">Grizz</div>
                  <p>{mode === "join"
                    ? <>{t("ob.joinDoneSpeech")}</>
                    : <>{t("ob.doneA")}<b>{t("ob.doneLoop")}</b>{t("ob.doneB")}</>}</p>
                </div>
                {promoNote && (
                  <div style={{ margin: "8px auto 0", maxWidth: 340, textAlign: "center", fontSize: 13.5, padding: "7px 12px", borderRadius: 10, background: promoNote.ok ? "rgba(62,224,143,.14)" : "rgba(255,170,0,.14)", color: promoNote.ok ? "#7dffb8" : "#ffc861" }}>
                    {promoNote.text}
                  </div>
                )}
                {mode === "create" && (
                  <div className="ob-loop">
                    {[["sparkle", t("ob.loopQuote")], ["schedule", t("ob.loopSchedule")], ["list", t("ob.loopWork")], ["money", t("ob.loopPaid")]].map(([ic, nm]) => (
                      <div key={nm} className="lp"><span className="b"><Icon name={ic} size={16} color="#7fb6ff" /></span>{nm}</div>
                    ))}
                  </div>
                )}
                <h2 className="ob-h2" style={{ marginTop: "auto", paddingBottom: 10 }}>
                  {mode === "join"
                    ? <><span className="ob-g">{t("ob.youreIn")}</span> 🎉</>
                    : <>{t("ob.readyA")}<span className="ob-g">{t("ob.readyB")}</span> 🎉</>}
                </h2>
              </>
            )}

          </div>
        </div>

        {/* Footer */}
        <div style={{ padding: "14px 22px calc(22px + env(safe-area-inset-bottom,0px))", display: "flex", gap: 10 }}>
          {stepIdx > minStep && (
            <button className="ob-btn ob-back" onClick={back} aria-label={t("ob.back")}>
              <Icon name="back" size={18} color="#9a9aa8" />
            </button>
          )}
          <button className="ob-btn ob-next" onClick={onPrimary} disabled={saving}>
            {primaryLabel}
            <Icon name={stepIdx === 2 ? "party" : "next"} size={16} color="#7dffb8" />
          </button>
        </div>
      </div>
    </div>
  );
}

const OB_CSS = `
.ob-pi{flex:1;height:4px;border-radius:2px;background:#22222e;transition:.4s}
.ob-pi.on{background:linear-gradient(90deg,#2E75B6,#7fb6ff);box-shadow:0 0 8px -1px rgba(46,139,255,.7)}
.ob-step{position:relative;animation:obSlide .45s cubic-bezier(.2,.8,.2,1) both}
@keyframes obSlide{from{opacity:0;transform:translateX(26px)}to{opacity:1;transform:none}}
.ob-speech{background:#12121a;border:1px solid #2a2a3a;border-radius:16px;padding:14px 16px;margin:12px 0 0;position:relative}
.ob-speech::before{content:"";position:absolute;top:-9px;left:50%;transform:translateX(-50%);border-left:9px solid transparent;border-right:9px solid transparent;border-bottom:9px solid #12121a}
.ob-who{font-family:Oswald,sans-serif;font-weight:600;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#7fb6ff;margin-bottom:4px}
.ob-speech p{font-size:15px;line-height:1.5;color:#e6e8ee}
.ob-speech b{color:#fff}
.ob-h2{font-family:Oswald,sans-serif;font-weight:700;font-size:26px;letter-spacing:.4px;text-transform:uppercase;text-align:center;line-height:1.1}
.ob-g{background:linear-gradient(90deg,#7fb6ff,#3ee08f);-webkit-background-clip:text;background-clip:text;color:transparent}
.ob-field{margin-top:11px}
.ob-field label{font-size:11px;font-weight:600;color:#9a9aa8;text-transform:uppercase;letter-spacing:.06em;display:block;margin-bottom:6px}
.ob-field input{width:100%;background:#0d0d15;border:1px solid #2a2a3a;border-radius:11px;padding:13px 14px;color:#f1f2f6;font-size:15px;font-family:inherit}
.ob-field input:focus{outline:none;border-color:#2E75B6;box-shadow:0 0 0 3px rgba(46,117,182,.2)}
.ob-opt{font-size:11px;color:#666;font-weight:400}
.ob-toggle{display:flex;margin-top:12px;border-radius:10px;overflow:hidden;border:1px solid #2a2a3a}
.ob-toggle button{flex:1;padding:9px;font-family:Oswald,sans-serif;font-weight:600;font-size:13px;text-transform:uppercase;letter-spacing:.04em;background:#0d0d15;color:#9a9aa8;border:none;cursor:pointer}
.ob-toggle button.on{background:#2E75B6;color:#fff}
.ob-trades{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:4px}
.ob-tile{display:flex;flex-direction:column;align-items:center;gap:6px;background:#12121a;border:1px solid #2a2a3a;border-radius:13px;padding:11px 6px;cursor:pointer;transition:.15s}
.ob-tile:hover{border-color:#3a3a4a}
.ob-tile.on{border-color:#2E75B6;background:rgba(46,117,182,.14);box-shadow:0 0 16px -5px rgba(46,117,182,.8)}
.ob-tile .ic{width:34px;height:34px;border-radius:9px;display:flex;align-items:center;justify-content:center;background:#1c1c28}
.ob-tile.on .ic{background:rgba(46,117,182,.22)}
.ob-tile .nm{font-family:Oswald,sans-serif;font-weight:600;font-size:11px;letter-spacing:.2px;text-transform:uppercase;color:#e6e8ee;text-align:center;line-height:1.1}
.ob-tpreview{background:linear-gradient(135deg,rgba(46,117,182,.1),rgba(46,117,182,.02));border:1px solid rgba(46,117,182,.35);border-radius:14px;padding:13px;margin-top:13px}
.ob-chips{display:flex;flex-wrap:wrap;gap:6px;margin:9px 0 10px}
.ob-chip{font-size:11px;font-weight:600;padding:5px 10px;border-radius:9px;background:#12121a;border:1px solid #2a2a3a;color:#cfd2da}
.ob-chip b{color:#7fb6ff}
.ob-starter .it{display:flex;align-items:center;gap:7px;font-size:11.5px;color:#cfd2da;padding:3px 0}
.ob-starter .d{width:6px;height:6px;border-radius:50%;background:#7fb6ff;flex-shrink:0}
.ob-loop{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:14px}
.ob-loop .lp{display:flex;flex-direction:column;align-items:center;gap:6px;background:#12121a;border:1px solid #1e1e2e;border-radius:12px;padding:11px 4px;font-family:Oswald,sans-serif;font-weight:600;font-size:11px;letter-spacing:.2px;text-transform:uppercase;color:#cfd2da}
.ob-loop .b{width:30px;height:30px;border-radius:9px;background:rgba(46,117,182,.18);display:flex;align-items:center;justify-content:center}
.ob-burst{position:absolute;top:120px;left:50%;width:8px;height:11px;border-radius:1px;opacity:0;animation:obBurst 1.1s .2s forwards}
@keyframes obBurst{0%{opacity:1;transform:translate(0,0) rotate(0)}100%{opacity:0;transform:translate(var(--bx),var(--by)) rotate(260deg)}}
.ob-btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:8px;font-family:Oswald,sans-serif;font-weight:600;font-size:16px;letter-spacing:.4px;text-transform:uppercase;padding:15px;border-radius:14px;cursor:pointer;border:none}
.ob-next{background:rgba(0,204,102,.16);border:1.5px solid rgba(0,204,102,.85);color:#7dffb8;box-shadow:0 0 24px -4px rgba(0,204,102,.55),inset 0 0 20px -10px rgba(0,204,102,.5)}
.ob-next:disabled{opacity:.6;cursor:wait}
.ob-back{flex:0 0 54px;background:#1c1c28;border:1px solid #2a2a3a;color:#9a9aa8}
@media (prefers-reduced-motion:reduce){
  .ob-step,.ob-burst{animation:none!important;opacity:1!important;transform:none!important}
}
`;
