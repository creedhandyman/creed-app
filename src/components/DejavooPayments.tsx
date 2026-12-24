"use client";
/**
 * Job screen (owner / manager): the job's Dejavoo card payments, each with a
 * Refund button. Blank amount = everything still refundable; the server voids
 * it when the batch is still open, else refunds (/api/dejavoo/refund →
 * lib/dejavoo-payments.ts). Renders nothing when the job has no Dejavoo
 * payments (every Stripe job).
 */
import { useCallback, useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { apiFetch } from "@/lib/api";
import { t } from "@/lib/i18n";
import { Icon } from "./Icon";
import { usd } from "@/lib/money";

interface DvPayment {
  referenceId: string;
  amount: number;
  tip: number;
  refunded: number;
  refundable: number;
  brand: string;
  last4: string;
  paidAt: string | null;
  sandbox: boolean;
}

const money = (n: number) => usd(n);

export default function DejavooPayments({ jobId, onChanged }: { jobId: string; onChanged?: () => void }) {
  const toast = useStore((s) => s.showToast);
  const confirm = useStore((s) => s.showConfirm);
  const [list, setList] = useState<DvPayment[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/dejavoo/payments?jobId=${encodeURIComponent(jobId)}`);
      if (!r.ok) return;
      const d = (await r.json()) as { payments?: DvPayment[] };
      setList(d.payments || []);
    } catch { /* offline: show nothing */ }
  }, [jobId]);
  useEffect(() => { void load(); }, [load]);

  if (!list.length) return null;

  const refund = async (p: DvPayment) => {
    const typed = amount.trim();
    const n = typed ? Number(typed.replace(/[$,]/g, "")) : p.refundable;
    if (!Number.isFinite(n) || n <= 0 || n > p.refundable + 0.001) {
      toast(t("dv.refundBadAmount").replace("{max}", money(p.refundable)), "error");
      return;
    }
    const ok = await confirm(
      t("dv.refundConfirmTitle"),
      t("dv.refundConfirmMsg").replace("{amount}", money(n)).replace("{card}", `${p.brand || t("dv.card")} ••${p.last4 || "----"}`),
      { confirmLabel: t("dv.refund"), danger: true },
    );
    if (!ok) return;
    setBusy(true);
    try {
      const r = await apiFetch("/api/dejavoo/refund", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referenceId: p.referenceId, amount: typed ? n : null }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d?.error || t("dv.refundFailed"), "error"); return; }
      toast((d.method === "void" ? t("dv.voided") : t("dv.refunded")).replace("{amount}", money((d.refundedCents || 0) / 100)), "success");
      setOpen(null);
      setAmount("");
      await load();
      onChanged?.();
    } catch {
      toast(t("dv.refundFailed"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ paddingTop: 10 }}>
      <div className="sl" style={{ marginBottom: 5 }}>{t("dv.cardPayments")}</div>
      {list.map((p) => (
        <div key={p.referenceId} style={{ padding: "5px 0", borderTop: "1px solid var(--color-border-dark-2, rgba(128,128,128,.2))" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5 }}>
            <Icon name="card" size={13} color="var(--color-dim)" />
            <span style={{ flex: 1, minWidth: 0 }}>
              {p.brand || t("dv.card")} ••{p.last4 || "----"}
              {p.paidAt ? <span className="dim"> · {new Date(p.paidAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span> : null}
              {p.sandbox ? <span className="dim"> · {t("dv.sandboxTag")}</span> : null}
            </span>
            <span style={{ fontFamily: "Oswald", color: "var(--color-money)" }}>{money(p.amount + p.tip)}</span>
          </div>
          {(p.tip > 0 || p.refunded > 0) && (
            <div className="dim" style={{ fontSize: 12.5, paddingLeft: 21 }}>
              {p.tip > 0 ? `${t("dv.tip")} ${money(p.tip)}` : ""}
              {p.tip > 0 && p.refunded > 0 ? " · " : ""}
              {p.refunded > 0 ? `${t("dv.refundedSoFar")} ${money(p.refunded)}` : ""}
            </div>
          )}
          {p.refundable > 0 && (open === p.referenceId ? (
            <div className="row" style={{ gap: 6, paddingTop: 6 }}>
              <input
                type="number" inputMode="decimal" min="0" step="0.01" value={amount}
                placeholder={`${t("dv.fullAmount")} ${money(p.refundable)}`}
                onChange={(e) => setAmount(e.target.value)}
                style={{ flex: 1, fontSize: 14 }}
              />
              <button className="br" disabled={busy} onClick={() => { void refund(p); }} style={{ fontSize: 13, padding: "6px 10px" }}>
                {busy ? "…" : t("dv.refund")}
              </button>
              <button className="bo" disabled={busy} onClick={() => { setOpen(null); setAmount(""); }} style={{ fontSize: 13, padding: "6px 10px" }}>
                {t("common.cancel")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => { setOpen(p.referenceId); setAmount(""); }}
              style={{ background: "none", border: "none", color: "var(--color-accent-red)", cursor: "pointer", fontSize: 13, padding: "2px 0 0 21px", display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              <Icon name="undo" size={12} /> {t("dv.refund")}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
