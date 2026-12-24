"use client";
/**
 * Change orders on a job (Jobs → a job → Money): extra work, or a credit,
 * agreed after the quote was approved. Rules: lib/change-orders.ts.
 *
 *  - Anyone on the job can write one down (a tech notes what they found).
 *  - Owner / manager price it, send it to the customer (who approves on the
 *    job's status page), or record a yes they were given in person / by phone.
 *  - Drafting, editing and sending are blob writes (patchBlob). Approving,
 *    declining and cancelling change the job's price, so they go through
 *    /api/jobs/change-order.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon";
import { t } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { useStore } from "@/lib/store";
import { patchBlob, SKIP } from "@/lib/job-write-client";
import {
  addChangeOrder, canChangeOrder, cleanCoInput, coAmountText, coApprovalText, editChangeOrder, readChangeOrders,
  sendChangeOrder, CO_MAX_PER_JOB, type ChangeOrder, type CoAction, type CoStatus, type CoVia,
} from "@/lib/change-orders";
import { usd } from "@/lib/money";

type JobLike = { id: string; status: string; client?: string | null; rooms?: unknown };

const STATUS_COLOR: Record<CoStatus, string> = {
  draft: "var(--color-dim)",
  sent: "var(--color-warning)",
  approved: "var(--color-success)",
  declined: "var(--color-accent-red)",
  void: "var(--color-dim)",
};
const field: React.CSSProperties = { width: "100%", padding: "11px 12px", fontSize: 16, borderRadius: 10, boxSizing: "border-box" };
const label: React.CSSProperties = { fontSize: 14, marginBottom: 5, display: "block" };

export default function ChangeOrders({ job, isAdmin, userName, onSend }: {
  job: JobLike;
  isAdmin: boolean;
  userName: string;
  /** Open the app's send sheet with a message for this change order. */
  onSend: (co: ChangeOrder) => void;
}) {
  const list = readChangeOrders(job.rooms);
  const open = canChangeOrder(job.status);
  const [editing, setEditing] = useState<{ id: string | null; title: string; note: string; amount: string; hours: string; materials: string } | null>(null);
  const [recording, setRecording] = useState<{ co: ChangeOrder; name: string; via: CoVia } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useStore.getState().showToast;

  if (!open && !list.length) return null;

  const startAdd = () => setEditing({ id: null, title: "", note: "", amount: "", hours: "", materials: "" });
  const startEdit = (c: ChangeOrder) => setEditing({ id: c.id, title: c.title, note: c.note || "", amount: c.amount ? String(c.amount) : "", hours: c.hours ? String(c.hours) : "", materials: c.materials ? String(c.materials) : "" });

  const saveEdit = async () => {
    if (!editing) return;
    const prior = editing.id ? list.find((c) => c.id === editing.id) : null;
    // A tech writes what they found; only the office sets or changes the price.
    const checked = cleanCoInput(isAdmin ? editing : { title: editing.title, note: editing.note, amount: prior?.amount, hours: prior?.hours, materials: prior?.materials });
    if (!checked.ok) { toast(checked.error, "warning"); return; }
    const value = checked.value;
    const id = editing.id || `co_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();
    setBusy(true);
    const res = await patchBlob(job.id, (b) => {
      const next = editing.id ? editChangeOrder(b, id, value) : addChangeOrder(b, value, { id, nowIso, by: userName });
      return next ? { changeOrders: next } : SKIP;
    });
    setBusy(false);
    if (!res.ok) { toast(t("co.saveFailed"), "error"); return; }
    setEditing(null);
  };

  const send = async (c: ChangeOrder) => {
    const nowIso = new Date().toISOString();
    const res = await patchBlob(job.id, (b) => {
      const next = sendChangeOrder(b, c.id, nowIso);
      return next ? { changeOrders: next } : SKIP;
    });
    if (!res.ok) { toast(t("co.saveFailed"), "error"); return; }
    onSend({ ...c, status: "sent", sent_at: nowIso });
  };

  const decide = async (c: ChangeOrder, action: CoAction, extra?: { name?: string; via?: CoVia }) => {
    setBusy(true);
    try {
      const res = await apiFetch("/api/jobs/change-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.id, coId: c.id, action, ...extra }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(data.error || t("co.saveFailed"), "error"); return false; }
      await useStore.getState().loadAll();
      toast(action === "approve" ? t("co.approvedToast").replace("{a}", coAmountText(c.amount)) : action === "decline" ? t("co.declinedToast") : t("co.cancelledToast"), "success");
      return true;
    } catch {
      toast(t("co.saveFailed"), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (c: ChangeOrder) => {
    const q = c.status === "approved" ? t("co.cancelApprovedQ").replace("{a}", coAmountText(c.amount)) : t("co.cancelQ");
    if (!await useStore.getState().showConfirm(t("co.cancel"), q)) return;
    void decide(c, "void");
  };

  const btn: React.CSSProperties = { fontSize: 14.5, padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: 6 };
  const statusWord = (s: CoStatus) => t(`co.status.${s}`);

  return (
    <div style={{ paddingTop: 12 }}>
      <div className="sl" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span>{t("co.title")}</span>
        {open && list.length < CO_MAX_PER_JOB && (
          <button className="bo" onClick={startAdd} style={{ ...btn, padding: "6px 11px" }}>
            <Icon name="add" size={14} /> {t("co.add")}
          </button>
        )}
      </div>
      {!list.length && <div className="dim" style={{ fontSize: 14.5, lineHeight: 1.4 }}>{t("co.empty")}</div>}

      {list.map((c) => {
        const dead = c.status === "void" || c.status === "declined";
        const waiting = c.status === "draft" || c.status === "sent";
        return (
          <div key={c.id} style={{ padding: "10px 0", borderTop: "1px solid color-mix(in srgb, currentColor 12%, transparent)", opacity: dead ? 0.6 : 1 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
              <div style={{ minWidth: 0, fontSize: 15.5, fontWeight: 600, lineHeight: 1.3, textDecoration: c.status === "void" ? "line-through" : undefined }}>
                <span className="dim" style={{ fontWeight: 400 }}>#{c.n}</span> {c.title}
              </div>
              <div style={{ fontFamily: "Oswald", fontSize: 17, whiteSpace: "nowrap", color: c.amount === 0 ? "var(--color-dim)" : c.amount < 0 ? "var(--color-warning)" : "var(--color-money)" }}>
                {c.amount === 0 ? t("co.noPrice") : coAmountText(c.amount)}
              </div>
            </div>
            {c.note && <div className="dim" style={{ fontSize: 14.5, lineHeight: 1.4, marginTop: 3, overflowWrap: "anywhere" }}>{c.note}</div>}
            <div style={{ fontSize: 14, marginTop: 5, color: STATUS_COLOR[c.status], fontWeight: 600 }}>
              {statusWord(c.status)}
              <span className="dim" style={{ fontWeight: 400 }}>
                {c.status === "approved" && coApprovalText(c) ? ` ${coApprovalText(c).replace(/^Approved /, "")}` : ""}
                {c.status === "draft" && c.created_by ? ` · ${c.created_by}` : ""}
                {isAdmin && (c.hours || c.materials) ? ` · ${[c.hours ? `${c.hours} h` : "", c.materials ? `${usd(c.materials)} ${t("co.matShort")}` : ""].filter(Boolean).join(", ")}` : ""}
              </span>
            </div>
            {isAdmin && c.status !== "void" && c.status !== "declined" && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginTop: 8 }}>
                {waiting && open && c.amount !== 0 && (
                  <button className="bb" disabled={busy} onClick={() => void send(c)} style={btn}>
                    <Icon name="send" size={14} /> {c.status === "sent" ? t("co.sendAgain") : t("co.send")}
                  </button>
                )}
                {waiting && open && c.amount !== 0 && (
                  <button className="bo" disabled={busy} onClick={() => setRecording({ co: c, name: job.client || "", via: "in_person" })} style={btn}>
                    <Icon name="checkCircle" size={14} /> {t("co.recordYes")}
                  </button>
                )}
                {waiting && (
                  <button className="bo" disabled={busy} onClick={() => startEdit(c)} style={btn}>
                    <Icon name="edit" size={14} /> {c.amount === 0 ? t("co.setPrice") : t("common.edit")}
                  </button>
                )}
                <button className="bo" disabled={busy} onClick={() => void cancel(c)} style={{ ...btn, color: "var(--color-dim)" }}>
                  {t("co.cancel")}
                </button>
              </div>
            )}
          </div>
        );
      })}

      {/* Drawn at the page root: inside the Money card a "fixed" sheet would be
          positioned (and see-through) against the card, not the screen. */}
      {editing && createPortal(
        <div className="sheet-overlay" onClick={() => !busy && setEditing(null)}>
          <div className="sheet cd" onClick={(e) => e.stopPropagation()} style={{ padding: 16 }}>
            <div style={{ fontFamily: "Oswald", fontSize: 19, marginBottom: 4 }}>{editing.id ? t("co.editTitle") : t("co.addTitle")}</div>
            <div className="dim" style={{ fontSize: 14.5, lineHeight: 1.4, marginBottom: 12 }}>{isAdmin ? t("co.addHelp") : t("co.addHelpTech")}</div>
            <label style={label}>{t("co.what")}</label>
            <input autoFocus value={editing.title} maxLength={140} onChange={(e) => setEditing({ ...editing, title: e.target.value })} placeholder={t("co.whatPh")} style={field} />
            <label style={{ ...label, marginTop: 12 }}>{t("co.why")}</label>
            <textarea value={editing.note} maxLength={1000} rows={3} onChange={(e) => setEditing({ ...editing, note: e.target.value })} placeholder={t("co.whyPh")} style={{ ...field, resize: "vertical" }} />
            {isAdmin && (
              <>
                <label style={{ ...label, marginTop: 12 }}>{t("co.price")}</label>
                <input inputMode="decimal" value={editing.amount} onChange={(e) => setEditing({ ...editing, amount: e.target.value.replace(/[^0-9.\-]/g, "") })} placeholder="0.00" style={field} />
                <div className="dim" style={{ fontSize: 13.5, marginTop: 4, lineHeight: 1.4 }}>{t("co.priceHelp")}</div>
                <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                  <div style={{ flex: 1 }}>
                    <label style={label}>{t("co.hours")}</label>
                    <input inputMode="decimal" value={editing.hours} onChange={(e) => setEditing({ ...editing, hours: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="0" style={field} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={label}>{t("co.materials")}</label>
                    <input inputMode="decimal" value={editing.materials} onChange={(e) => setEditing({ ...editing, materials: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="0.00" style={field} />
                  </div>
                </div>
                <div className="dim" style={{ fontSize: 13.5, marginTop: 4, lineHeight: 1.4 }}>{t("co.internalHelp")}</div>
              </>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <button className="bo" disabled={busy} onClick={() => setEditing(null)} style={{ flex: 1, padding: 12, fontSize: 15 }}>{t("common.cancel")}</button>
              <button className="bb" disabled={busy} onClick={() => void saveEdit()} style={{ flex: 2, padding: 12, fontSize: 15 }}>{t("common.save")}</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {recording && createPortal(
        <div className="sheet-overlay" onClick={() => !busy && setRecording(null)}>
          <div className="sheet cd" onClick={(e) => e.stopPropagation()} style={{ padding: 16 }}>
            <div style={{ fontFamily: "Oswald", fontSize: 19, marginBottom: 4 }}>{t("co.recordTitle")}</div>
            <div style={{ fontSize: 15, lineHeight: 1.4, marginBottom: 12 }}>
              #{recording.co.n} {recording.co.title} · <b>{coAmountText(recording.co.amount)}</b>
            </div>
            <label style={label}>{t("co.whoSaidYes")}</label>
            <input value={recording.name} maxLength={100} onChange={(e) => setRecording({ ...recording, name: e.target.value })} style={field} />
            <label style={{ ...label, marginTop: 12 }}>{t("co.how")}</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {(["in_person", "phone", "paper"] as CoVia[]).map((v) => (
                <button key={v} className={recording.via === v ? "bb" : "bo"} onClick={() => setRecording({ ...recording, via: v })} style={{ padding: "9px 13px", fontSize: 14.5 }}>
                  {t(`co.via.${v}`)}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <button className="bo" disabled={busy} onClick={() => setRecording(null)} style={{ flex: 1, padding: 12, fontSize: 15 }}>{t("common.cancel")}</button>
              <button
                className="bg" disabled={busy}
                onClick={async () => {
                  if (!recording.name.trim()) { toast(t("co.needName"), "warning"); return; }
                  if (await decide(recording.co, "approve", { name: recording.name.trim(), via: recording.via })) setRecording(null);
                }}
                style={{ flex: 2, padding: 12, fontSize: 15 }}
              >
                {t("co.recordSave")}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
