"use client";
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { isPushSupported, isSubscribed, enablePush } from "@/lib/push";
import { t } from "@/lib/i18n";
import { Icon, type IconName } from "./Icon";
import type { AppNotification, NotificationType } from "@/lib/types";
import { quickQuestionOffer, quickQuestionText } from "@/lib/quote-followup";
import { smsHref } from "@/lib/job-send";
import { getStatusLink } from "@/lib/api";
import { markQuoteSent } from "@/lib/quote-send";

interface Props {
  onClose: () => void;
  /** Deep-link to a job's detail screen (notification.job_id). */
  onOpenJob?: (jobId: string) => void;
  /** Open Operations on a sub-tab — join requests → Team, payday alerts → Payroll. */
  onOpenOps?: (tab?: string) => void;
  /** Open Texts on a conversation — a customer's text reply. */
  onOpenTexts?: (target?: { phone?: string; jobId?: string; at?: string }) => void;
}

/** Compact relative time — "just now", "5m", "3h", "2d", else a date. */
function ago(iso?: string): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (s < 60) return t("notif.justNow");
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const META: Record<NotificationType, { icon: IconName; color: string }> = {
  job_assigned: { icon: "worker", color: "#2e8bff" },
  new_lead: { icon: "sparkle", color: "#ff5fa8" },
  payment_received: { icon: "money", color: "#00e676" },
  payroll_alert: { icon: "pay", color: "#f5b400" },
  join_request: { icon: "clients", color: "#8cc0ff" },
  quote_approved: { icon: "checkCircle", color: "#ff9f43" },
  job_scheduled: { icon: "schedule", color: "#f5c400" },
  quote_viewed: { icon: "eye", color: "#3ee08f" },
  quote_followup: { icon: "send", color: "#8cc0ff" },
  text_reply: { icon: "texts", color: "#38bdf8" },
  invoice_reminder: { icon: "receipt", color: "#f5b400" },
  visit_reminder: { icon: "schedule", color: "#f5c400" },
};

export default function NotificationsPanel({ onClose, onOpenJob, onOpenOps, onOpenTexts }: Props) {
  const notifications = useStore((s) => s.notifications);
  const markRead = useStore((s) => s.markNotificationRead);
  const markAll = useStore((s) => s.markAllNotificationsRead);
  const jobs = useStore((s) => s.jobs);
  const customers = useStore((s) => s.customers);
  const user = useStore((s) => s.user);
  const org = useStore((s) => s.org);

  // One-tap "any questions?" text on an unsigned quote: opens the owner's own
  // Messages app with the text filled in (never Twilio). Opening it counts as
  // a follow-up (quote_sent_at = last contact), so the automatic one waits.
  const askTarget = (n: AppNotification) => {
    const job = n.job_id ? jobs.find((j) => j.id === n.job_id) : undefined;
    const cust = job?.customer_id ? customers.find((c) => c.id === job.customer_id) : undefined;
    return job && quickQuestionOffer(n, job, cust?.phone) ? { job, cust: cust! } : null;
  };
  const [askBusy, setAskBusy] = useState("");
  const textQuestion = async (n: AppNotification) => {
    const tgt = askTarget(n);
    if (!tgt || askBusy) return;
    setAskBusy(n.id);
    if (!n.read_at) markRead(n.id);
    let link = "";
    try { link = await getStatusLink(tgt.job.id); } catch { link = ""; }
    const msg = quickQuestionText({ customer: tgt.job.client || tgt.cust.name, owner: user?.name, business: org?.name, property: tgt.job.property, link });
    setAskBusy("");
    void markQuoteSent(tgt.job.id);
    window.location.href = smsHref(tgt.cust.phone, msg);
  };

  // Push-enable nudge at the top — checked after mount (avoids SSR/hydration
  // mismatch), auto-hides once this device is subscribed.
  const [pushChecked, setPushChecked] = useState(false);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  useEffect(() => {
    const sup = isPushSupported();
    setPushSupported(sup);
    if (sup) isSubscribed().then((v) => { setPushOn(v); setPushChecked(true); });
    else setPushChecked(true);
  }, []);
  const enablePushHere = async () => {
    setPushBusy(true);
    const r = await enablePush();
    setPushBusy(false);
    if (r.ok) { setPushOn(true); useStore.getState().showToast(t("notif.pushOn"), "success"); }
    else useStore.getState().showToast(r.error || t("notif.pushFailed"), "error");
  };

  const sorted = [...notifications].sort((a, b) =>
    (b.created_at || "").localeCompare(a.created_at || ""),
  );
  const unread = sorted.filter((n) => !n.read_at).length;

  // Where a row goes when tapped: its job, else (no job) the Ops area the
  // alert is about. null = read-only row.
  const routeOf = (n: AppNotification): (() => void) | null => {
    // A customer's text opens the conversation (its job's, else the list).
    if (n.type === "text_reply" && onOpenTexts) return () => onOpenTexts(n.job_id ? { jobId: n.job_id, at: n.created_at || undefined } : undefined);
    if (n.job_id && onOpenJob) return () => onOpenJob(n.job_id!);
    if (n.type === "join_request" && onOpenOps) return () => onOpenOps("team");
    if (n.type === "payroll_alert" && onOpenOps) return () => onOpenOps("payroll");
    return null;
  };

  const tap = (n: AppNotification) => {
    if (!n.read_at) markRead(n.id);
    const go = routeOf(n);
    if (go) {
      go();
      onClose();
    }
  };

  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.45)" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="fi"
        style={{
          position: "absolute",
          top: 58,
          right: 12,
          left: 12,
          maxWidth: 420,
          marginLeft: "auto",
          maxHeight: "min(72vh, 560px)",
          display: "flex",
          flexDirection: "column",
          padding: 0,
          overflow: "hidden",
          borderRadius: "var(--r-xl)",
          background: "var(--color-card-dark)",
          border: "1.5px solid rgba(46,139,255,0.6)",
          boxShadow: "0 0 24px -2px rgba(46,139,255,0.4), inset 0 0 22px -8px rgba(46,139,255,0.2), 0 20px 50px rgba(0,0,0,0.6)",
        }}
      >
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "13px 14px", borderBottom: "1px solid var(--color-border-dark)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="bell" size={16} color="var(--color-primary)" />
            <span style={{ fontFamily: "Oswald", fontWeight: 600, fontSize: 17, letterSpacing: ".4px", textTransform: "uppercase" }}>{t("notif.title")}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {unread > 0 && (
              <button onClick={() => markAll()} style={{ background: "none", border: "none", color: "var(--color-primary)", fontSize: 13.5, fontWeight: 600, cursor: "pointer", padding: 2 }}>
                {t("notif.markAll")}
              </button>
            )}
            <button onClick={onClose} aria-label={t("common.close")} style={{ background: "none", border: "none", color: "var(--color-dim)", cursor: "pointer", padding: 2, display: "inline-flex" }}>
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>

        {/* Push enable nudge — auto-hides once this device is subscribed */}
        {pushChecked && pushSupported && !pushOn && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 14px", borderBottom: "1px solid var(--color-border-dark)", background: "rgba(46,139,255,.08)" }}>
            <Icon name="bell" size={16} color="var(--color-primary)" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{t("notif.pushTitle")}</div>
              <div className="dim" style={{ fontSize: 12 }}>{t("notif.pushSub")}</div>
            </div>
            <button className="bb" onClick={enablePushHere} disabled={pushBusy} style={{ flexShrink: 0, padding: "6px 12px", fontSize: 13 }}>
              {pushBusy ? "…" : t("notif.pushEnable")}
            </button>
          </div>
        )}
        {pushChecked && !pushSupported && (
          <div className="dim" style={{ fontSize: 12, padding: "10px 14px", borderBottom: "1px solid var(--color-border-dark)" }}>
            {t("notif.pushInstall")}
          </div>
        )}

        {/* List */}
        <div style={{ overflowY: "auto", flex: 1 }}>
          {sorted.length === 0 ? (
            <div style={{ textAlign: "center", padding: "38px 18px", color: "var(--color-dim)" }}>
              <Icon name="bell" size={28} color="var(--color-dim)" />
              <div style={{ fontSize: 15, marginTop: 10 }}>{t("notif.empty")}</div>
            </div>
          ) : (
            sorted.map((n) => {
              const m = META[n.type] || { icon: "info" as IconName, color: "var(--color-primary)" };
              const isUnread = !n.read_at;
              return (
                <div
                  key={n.id}
                  onClick={() => tap(n)}
                  style={{
                    display: "flex",
                    gap: 11,
                    padding: "12px 14px",
                    cursor: routeOf(n) ? "pointer" : "default",
                    borderBottom: "1px solid var(--color-border-dark)",
                    background: isUnread ? `linear-gradient(90deg, ${m.color}18, transparent 70%)` : "transparent",
                    borderLeft: isUnread ? `2px solid ${m.color}` : "2px solid transparent",
                  }}
                >
                  <div style={{ width: 34, height: 34, borderRadius: 10, flexShrink: 0, background: `${m.color}22`, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Icon name={m.icon} size={17} color={m.color} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{n.title}</span>
                      <span className="dim" style={{ fontSize: 12.5, whiteSpace: "nowrap", flexShrink: 0 }}>{ago(n.created_at)}</span>
                    </div>
                    <div className="dim" style={{ fontSize: 13.5, marginTop: 2, lineHeight: 1.35 }}>{n.body}</div>
                    {askTarget(n) && (
                      <button
                        className="bo"
                        onClick={(e) => { e.stopPropagation(); void textQuestion(n); }}
                        disabled={askBusy === n.id}
                        style={{ marginTop: 8, padding: "6px 12px", fontSize: 13, display: "inline-flex", alignItems: "center", gap: 6 }}
                      >
                        <Icon name="texts" size={14} /> {askBusy === n.id ? "…" : t("notif.askQuestions")}
                      </button>
                    )}
                  </div>
                  {isUnread && (
                    <span style={{ width: 8, height: 8, borderRadius: 4, background: "var(--color-primary)", flexShrink: 0, marginTop: 6 }} />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
