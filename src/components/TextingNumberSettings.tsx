"use client";
/**
 * "Your own texting number" (lib/org-sms.ts). Business side: a sign-up form
 * for the carrier registration a texting number needs, then a plain status.
 * Admin side (platform admin, System check): every sign-up, and a form to
 * record the Twilio subaccount / Messaging Service / number once approved.
 * Both render nothing unless the server has ORG_SMS_NUMBERS=1.
 */
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { defaultOptInHow, type TextingStatus } from "@/lib/org-sms";

type State = {
  enabled: boolean; ready?: boolean; status?: TextingStatus; number?: string | null; note?: string | null;
  application?: Record<string, unknown> | null;
};

const FIELDS: { key: string; label: string; soleProp?: boolean; standard?: boolean; type?: string; ph?: string }[] = [
  { key: "legalName", label: "txn.legalName" },
  { key: "brandName", label: "txn.brandName" },
  { key: "ein", label: "txn.ein", standard: true, ph: "12-3456789" },
  { key: "website", label: "txn.website", ph: "https://" },
  { key: "street", label: "txn.street" },
  { key: "city", label: "txn.city" },
  { key: "state", label: "txn.state", ph: "KS" },
  { key: "zip", label: "txn.zip" },
  { key: "contactName", label: "txn.contactName" },
  { key: "contactTitle", label: "txn.contactTitle" },
  { key: "contactEmail", label: "txn.contactEmail", type: "email" },
  { key: "contactPhone", label: "txn.contactPhone", type: "tel" },
  { key: "areaCode", label: "txn.areaCode", ph: "316" },
];

export default function TextingNumberCard() {
  const org = useStore((s) => s.org);
  const [st, setSt] = useState<State | null>(null);
  const [form, setForm] = useState<Record<string, unknown> | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = () =>
    apiFetch("/api/texting").then((r) => (r.ok ? r.json() : { enabled: false })).then((j: State) => setSt(j)).catch(() => setSt({ enabled: false }));
  useEffect(() => { void load(); }, []);

  if (!st?.enabled) return null;
  const status = st.status || "none";

  const start = () => setForm({
    brandType: "standard",
    legalName: org?.name || "",
    street: "", city: "", state: "", zip: "",
    contactEmail: org?.email || "",
    optInHow: defaultOptInHow(org?.name || ""),
    agreed: false,
    ...(st.application || {}),
  });
  const set = (k: string, v: unknown) => setForm((f) => ({ ...(f || {}), [k]: v }));
  const submit = async () => {
    if (!form) return;
    setBusy(true);
    const r = await apiFetch("/api/texting", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      setMissing(Array.isArray(j.missing) ? j.missing : []);
      useStore.getState().showToast(j.error || t("txn.saveFailed"), "error");
      return;
    }
    setForm(null);
    setMissing([]);
    useStore.getState().showToast(t("txn.sent"), "success");
    void load();
  };

  const bad = (k: string) => missing.includes(k);
  const soleProp = form?.brandType === "sole_prop";

  return (
    <div className="cd mb">
      <h4 style={{ margin: "0 0 4px" }}>{t("txn.title")}</h4>
      <div className="dim" style={{ fontSize: 13.5, marginBottom: 10 }}>{t("txn.sub")}</div>
      {!st.ready ? (
        <div className="dim" style={{ fontSize: 13 }}>{t("txn.notReady")}</div>
      ) : form ? (
        <div>
          <div className="row" style={{ gap: 8, marginBottom: 8 }}>
            {(["standard", "sole_prop"] as const).map((b) => (
              <button key={b} className={form.brandType === b ? "bb" : "bo"} onClick={() => set("brandType", b)} style={{ flex: 1, fontSize: 13 }}>
                {t(b === "standard" ? "txn.hasEin" : "txn.noEin")}
              </button>
            ))}
          </div>
          {FIELDS.filter((f) => !(soleProp && f.standard)).map((f) => (
            <label key={f.key} style={{ display: "block", marginBottom: 8, fontSize: 13 }}>
              <span style={{ color: bad(f.key) ? "var(--color-danger, #ff6b6b)" : "var(--color-dim)" }}>{t(f.label)}{bad(f.key) ? ` · ${t("txn.needed")}` : ""}</span>
              <input className="fi" type={f.type || "text"} placeholder={f.ph} value={String(form[f.key] ?? "")} onChange={(e) => set(f.key, e.target.value)} style={{ width: "100%" }} />
            </label>
          ))}
          {soleProp && <div className="dim" style={{ fontSize: 12.5, marginBottom: 8 }}>{t("txn.solePropNote")}</div>}
          <label style={{ display: "block", marginBottom: 8, fontSize: 13 }}>
            <span style={{ color: bad("optInHow") ? "var(--color-danger, #ff6b6b)" : "var(--color-dim)" }}>{t("txn.optInHow")}</span>
            <textarea className="fi" rows={4} value={String(form.optInHow ?? "")} onChange={(e) => set("optInHow", e.target.value)} style={{ width: "100%" }} />
          </label>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, marginBottom: 10, color: bad("agreed") ? "var(--color-danger, #ff6b6b)" : undefined }}>
            <input type="checkbox" checked={form.agreed === true} onChange={(e) => set("agreed", e.target.checked)} />
            <span>{t("txn.agree")}</span>
          </label>
          <div className="row" style={{ gap: 8 }}>
            <button className="bo" onClick={() => { setForm(null); setMissing([]); }} style={{ flex: 1 }}>{t("common.cancel")}</button>
            <button className="bb" onClick={submit} disabled={busy} style={{ flex: 2 }}>{busy ? "…" : t("txn.submit")}</button>
          </div>
        </div>
      ) : (
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 600 }}>{t(`txn.status.${status}`)}</div>
          {status === "approved" && st.number && <div className="dim" style={{ fontSize: 13, marginTop: 2 }}>{st.number}</div>}
          {status === "needs_fix" && st.note && <div style={{ fontSize: 13, marginTop: 4 }}>{st.note}</div>}
          {(status === "none" || status === "needs_fix" || status === "off") && (
            <button className="bb" onClick={start} style={{ marginTop: 10, width: "100%" }}>{t(status === "none" ? "txn.getNumber" : "txn.fixIt")}</button>
          )}
          {status === "requested" && <button className="bo" onClick={start} style={{ marginTop: 10, width: "100%" }}>{t("txn.edit")}</button>}
        </div>
      )}
    </div>
  );
}

type AdminRow = {
  org_id: string; org_name: string; status: string; brand_type: string | null; requested_at: string | null;
  application: Record<string, unknown> | null; subaccount_sid: string | null; messaging_service_sid: string | null;
  phone_number: string | null; admin_note: string | null;
};

/** Platform admin: sign-ups to register in Twilio, and the approval record. */
export function TextingAdminPanel() {
  const [rows, setRows] = useState<AdminRow[] | null>(null);
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const load = () => apiFetch("/api/texting/admin").then(async (r) => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(j.error || `Error ${r.status}`); return; }
    setRows(j.rows || []);
  });
  useEffect(() => { void load(); }, []);
  if (err === "ORG_SMS_NUMBERS is off.") return null;
  const save = async () => {
    if (!edit) return;
    const r = await apiFetch("/api/texting/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(edit) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { useStore.getState().showToast(j.error || "Couldn't save", "error"); return; }
    setEdit(null);
    void load();
  };
  return (
    <div className="cd mb">
      <h4 style={{ margin: "0 0 6px" }}>Business texting numbers</h4>
      {err && <div className="dim" style={{ fontSize: 13 }}>{err}</div>}
      {rows && rows.length === 0 && <div className="dim" style={{ fontSize: 13 }}>No sign-ups yet.</div>}
      {(rows || []).map((r) => (
        <div key={r.org_id} style={{ borderTop: "1px solid var(--color-border-dark)", padding: "8px 0", fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <b>{r.org_name || r.org_id}</b><span className="dim">{r.status}{r.brand_type ? ` · ${r.brand_type}` : ""}</span>
          </div>
          {r.phone_number && <div className="dim">{r.phone_number}</div>}
          {r.application && (
            <details><summary className="dim" style={{ cursor: "pointer" }}>Registration details</summary>
              <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, margin: "6px 0" }}>{JSON.stringify(r.application, null, 2)}</pre>
            </details>
          )}
          {edit?.orgId === r.org_id ? (
            <div style={{ marginTop: 6 }}>
              <select className="fi" value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })} style={{ width: "100%", marginBottom: 6 }}>
                {["requested", "in_review", "approved", "needs_fix", "off"].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              {(["subaccount_sid", "messaging_service_sid", "phone_number", "admin_note"] as const).map((k) => (
                <input key={k} className="fi" placeholder={k} value={edit[k] || ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} style={{ width: "100%", marginBottom: 6 }} />
              ))}
              <div className="row" style={{ gap: 8 }}>
                <button className="bo" onClick={() => setEdit(null)} style={{ flex: 1 }}>Cancel</button>
                <button className="bb" onClick={save} style={{ flex: 1 }}>Save</button>
              </div>
            </div>
          ) : (
            <button className="bo" style={{ marginTop: 6, fontSize: 12.5, padding: "4px 10px" }} onClick={() => setEdit({
              orgId: r.org_id, status: r.status, subaccount_sid: r.subaccount_sid || "", messaging_service_sid: r.messaging_service_sid || "",
              phone_number: r.phone_number || "", admin_note: r.admin_note || "",
            })}>Update</button>
          )}
        </div>
      ))}
    </div>
  );
}
