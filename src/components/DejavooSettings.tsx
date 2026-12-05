"use client";
/**
 * Ops → Settings → Payments: take cards through the business's own Dejavoo
 * (iPOSpays) merchant account instead of Stripe. TPN, API key, Secret key and
 * Ecom token go to /api/dejavoo/settings, which stores them encrypted and only
 * ever answers "saved · ends in 1234". The keys are typed here by the owner,
 * never pasted anywhere else. Test connection moves no money.
 */
import { useCallback, useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { apiFetch } from "@/lib/api";
import { t } from "@/lib/i18n";
import { Icon } from "./Icon";

interface Saved {
  enabled: boolean;
  environment: "sandbox" | "live";
  tpn: string;
  apiKeyLast4: string;
  hasSecretKey: boolean;
  ecomTokenLast4: string;
  readable: boolean;
  updatedAt: string | null;
}
interface DvState { keyConfigured: boolean; setup: boolean; saved: Saved | null }
interface TestResult { auth: "ok" | "failed"; authMessage?: string; ecom: "ok" | "refused" | "unknown"; ecomMessage?: string; environment: string }

export async function fetchDejavooState(): Promise<DvState | null> {
  try {
    const r = await apiFetch("/api/dejavoo/settings");
    if (!r.ok) return null;
    return (await r.json()) as DvState;
  } catch {
    return null;
  }
}

/** For the Settings list row badge: "Dejavoo" when it is on. */
export function useDejavooState(): DvState | null {
  const [s, setS] = useState<DvState | null>(null);
  useEffect(() => { let on = true; fetchDejavooState().then((v) => { if (on) setS(v); }); return () => { on = false; }; }, []);
  return s;
}

export default function DejavooSettings() {
  const toast = useStore((s) => s.showToast);
  const confirm = useStore((s) => s.showConfirm);
  const isOwner = useStore((s) => s.user?.role === "owner");
  const loadAll = useStore((s) => s.loadAll);
  const [st, setSt] = useState<DvState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [env, setEnv] = useState<"sandbox" | "live">("sandbox");
  const [tpn, setTpn] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [ecomToken, setEcomToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);

  const load = useCallback(async () => {
    const s = await fetchDejavooState();
    setSt(s);
    setLoaded(true);
    if (s?.saved) { setEnv(s.saved.environment); setTpn(s.saved.tpn); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (enabled?: boolean) => {
    setBusy(enabled === undefined ? "save" : enabled ? "on" : "off");
    setTest(null);
    try {
      const r = await apiFetch("/api/dejavoo/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", environment: env, tpn, apiKey, secretKey, ecomToken, ...(enabled === undefined ? {} : { enabled }) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d?.error || t("dv.saveFailed"), "error"); return; }
      setSt(d as DvState);
      setApiKey(""); setSecretKey(""); setEcomToken("");
      toast(enabled === true ? t("dv.turnedOn") : enabled === false ? t("dv.turnedOff") : t("dv.saved"), "success");
      // The pay buttons follow organizations.card_processor.
      if (enabled !== undefined) await loadAll().catch(() => { /* next poll */ });
    } catch {
      toast(t("dv.saveFailed"), "error");
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    setBusy("test");
    setTest(null);
    try {
      const r = await apiFetch("/api/dejavoo/settings", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d?.error || t("dv.testFailed"), "error"); return; }
      setTest(d as TestResult);
    } catch {
      toast(t("dv.testFailed"), "error");
    } finally {
      setBusy(null);
    }
  };

  const toggle = async () => {
    const on = !st?.saved?.enabled;
    if (on && env === "live") {
      const ok = await confirm(t("dv.liveConfirmTitle"), t("dv.liveConfirmMsg"), { confirmLabel: t("dv.turnOn") });
      if (!ok) return;
    }
    await save(on);
  };

  if (!loaded) return <div className="cd dim" style={{ fontSize: 14 }}>{t("dv.loading")}</div>;
  if (!st) return <div className="cd dim" style={{ fontSize: 14 }}>{t("dv.loadFailed")}</div>;

  const saved = st.saved;
  const on = saved?.enabled === true;
  const hint = (last4: string) => (last4 ? `${t("dv.savedEnds")} ${last4}` : "");
  const lbl = { fontSize: 13, marginTop: 10, display: "block" } as const;
  const inp = { width: "100%", marginTop: 4, fontSize: 14 } as const;

  return (
    <div className="cd">
      <h4 style={{ fontSize: 16, marginBottom: 6, display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Icon name="card" size={16} color="var(--color-primary)" />
        {t("dv.title")}
      </h4>
      <div className="dim" style={{ fontSize: 14, marginBottom: 10 }}>{t("dv.help")}</div>

      {!st.setup && <div className="dim" style={{ fontSize: 13.5, color: "var(--color-warning)", marginBottom: 8 }}>{t("dv.notSetUp")}</div>}
      {st.setup && !st.keyConfigured && <div className="dim" style={{ fontSize: 13.5, color: "var(--color-warning)", marginBottom: 8 }}>{t("dv.noKey")}</div>}
      {saved && !saved.readable && (saved.apiKeyLast4 || saved.ecomTokenLast4) && (
        <div style={{ fontSize: 13.5, color: "var(--color-accent-red)", marginBottom: 8 }}>{t("dv.unreadable")}</div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 8, border: "1px solid var(--color-border-dark-2, rgba(128,128,128,.3))" }}>
        <span style={{ width: 9, height: 9, borderRadius: 5, background: on ? "var(--color-success)" : "var(--color-dim)" }} />
        <span style={{ flex: 1, fontSize: 14 }}>
          {on ? t("dv.statusOn").replace("{env}", saved?.environment === "live" ? t("dv.live") : t("dv.sandbox")) : t("dv.statusOff")}
        </span>
        {isOwner && st.setup && st.keyConfigured && (
          <button className={on ? "bo" : "bg"} disabled={!!busy} onClick={() => { void toggle(); }} style={{ fontSize: 13, padding: "6px 12px" }}>
            {busy === "on" || busy === "off" ? "…" : on ? t("dv.turnOff") : t("dv.turnOn")}
          </button>
        )}
      </div>

      {isOwner ? (
        <>
          <label className="sl" style={lbl}>{t("dv.environment")}</label>
          <div className="row" style={{ gap: 6, marginTop: 4 }}>
            {(["sandbox", "live"] as const).map((e) => (
              <button key={e} type="button" className={env === e ? "bb" : "bo"} onClick={() => setEnv(e)} style={{ flex: 1, fontSize: 13, padding: "6px" }}>
                {e === "live" ? t("dv.live") : t("dv.sandbox")}
              </button>
            ))}
          </div>

          <label className="sl" style={lbl}>{t("dv.tpn")}</label>
          <input value={tpn} onChange={(e) => setTpn(e.target.value.replace(/[^\d]/g, "").slice(0, 12))} inputMode="numeric" placeholder="123456789012" style={inp} />

          <label className="sl" style={lbl}>{t("dv.apiKey")}</label>
          <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={hint(saved?.apiKeyLast4 || "")} style={inp} />

          <label className="sl" style={lbl}>{t("dv.secretKey")}</label>
          <input type="password" autoComplete="off" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} placeholder={saved?.hasSecretKey ? t("dv.savedHidden") : ""} style={inp} />

          <label className="sl" style={lbl}>{t("dv.ecomToken")}</label>
          <input type="password" autoComplete="off" value={ecomToken} onChange={(e) => setEcomToken(e.target.value)} placeholder={hint(saved?.ecomTokenLast4 || "")} style={inp} />
          <div className="dim" style={{ fontSize: 12.5, marginTop: 4 }}>{t("dv.whereKeys")}</div>

          <div className="row" style={{ gap: 6, marginTop: 12 }}>
            <button className="bb" disabled={!!busy || !st.setup || !st.keyConfigured} onClick={() => { void save(); }} style={{ flex: 1, fontSize: 14 }}>
              {busy === "save" ? "…" : t("common.save")}
            </button>
            <button className="bo" disabled={!!busy || !saved?.readable} onClick={() => { void runTest(); }} style={{ flex: 1, fontSize: 14 }}>
              {busy === "test" ? "…" : t("dv.test")}
            </button>
          </div>
        </>
      ) : (
        <>
          {saved?.tpn && <div className="dim" style={{ fontSize: 13.5, marginTop: 8 }}>{t("dv.tpn")}: {saved.tpn}</div>}
          <div className="dim" style={{ fontSize: 13, marginTop: 6 }}>{t("dv.ownerOnly")}</div>
          {saved?.readable && (
            <button className="bo" disabled={!!busy} onClick={() => { void runTest(); }} style={{ marginTop: 10, fontSize: 14 }}>
              {busy === "test" ? "…" : t("dv.test")}
            </button>
          )}
        </>
      )}

      {test && (
        <div style={{ marginTop: 10, fontSize: 13.5, lineHeight: 1.5 }}>
          <div style={{ color: test.auth === "ok" ? "var(--color-success)" : "var(--color-accent-red)" }}>
            {test.auth === "ok" ? "✅" : "⚠️"} {t("dv.testAuth")}: {test.auth === "ok" ? t("dv.ok") : test.authMessage || t("dv.failed")}
          </div>
          <div style={{ color: test.ecom === "ok" ? "var(--color-success)" : test.ecom === "refused" ? "var(--color-accent-red)" : "var(--color-warning)" }}>
            {test.ecom === "ok" ? "✅" : "⚠️"} {t("dv.testEcom")}: {test.ecom === "ok" ? t("dv.ok") : test.ecom === "refused" ? t("dv.refused") : `${t("dv.unsure")}${test.ecomMessage ? ` (${test.ecomMessage})` : ""}`}
          </div>
        </div>
      )}

      <div className="dim" style={{ fontSize: 12.5, marginTop: 12 }}>{t("dv.notes")}</div>
    </div>
  );
}
