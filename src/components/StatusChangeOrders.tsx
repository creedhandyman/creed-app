"use client";
/**
 * Change orders on the customer's /status page: the ones waiting for their
 * answer (approve with a typed name, or decline) and the ones already
 * approved. English, like the rest of that page. Rules: lib/change-orders.ts;
 * the answer goes to /api/jobs/change-order with the link's token.
 */
import { useRef, useState } from "react";
import { Icon } from "./Icon";
import { coAmountText, readChangeOrders, type ChangeOrder } from "@/lib/change-orders";
import { usd } from "@/lib/money";

export default function StatusChangeOrders({ jobId, token, rooms, orgName, defaultName, total }: {
  jobId: string;
  token: string | null;
  rooms: unknown;
  orgName: string;
  defaultName: string;
  /** The job's current total (already includes approved change orders). */
  total: number;
}) {
  const list = readChangeOrders(rooms);
  const pending = list.filter((c) => c.status === "sent");
  const approved = list.filter((c) => c.status === "approved");
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const sending = useRef(false);

  if (!pending.length && !approved.length) return null;

  const answer = async (c: ChangeOrder, action: "approve" | "decline") => {
    const name = (names[c.id] ?? defaultName).trim();
    if (action === "approve" && !name) { setError("Please type your full name to approve."); return; }
    if (sending.current) return;
    sending.current = true;
    setError("");
    setBusy(c.id);
    try {
      const res = await fetch("/api/jobs/change-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, coId: c.id, action, token: token || "", name, shownAmount: c.amount }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        sending.current = false;
        setError(res.status < 500 && data?.error ? data.error : "That didn't go through. Please try again.");
        setBusy("");
        if (data?.stale) setTimeout(() => window.location.reload(), 2500);
        return;
      }
      setDone(action === "approve" ? "Approved. Thank you!" : "Declined. We won't do that extra work.");
      // Reload so the total, balance and pay buttons all show the new price.
      setTimeout(() => window.location.reload(), 1200);
    } catch {
      sending.current = false;
      setError("We couldn't tell if that went through. Check your signal, then reload this page to see.");
      setBusy("");
    }
  };

  return (
    <div className="card" style={pending.length ? { borderColor: "#ff8800" } : undefined}>
      <div className="lbl">{pending.length ? "Extra work needs your approval" : "Approved changes"}</div>

      {pending.map((c, i) => (
        <div key={c.id} style={i < pending.length - 1 || approved.length ? { paddingBottom: 14, marginBottom: 14, borderBottom: "1px solid #1e1e2e" } : undefined}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
            <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.3 }}>{c.title}</div>
            <div style={{ fontFamily: "Oswald, sans-serif", fontSize: 20, whiteSpace: "nowrap", color: c.amount < 0 ? "#3ee08f" : "#f1f2f6" }}>{coAmountText(c.amount)}</div>
          </div>
          {c.note && <div style={{ fontSize: 15, color: "#b6b6c4", lineHeight: 1.45, marginTop: 5, overflowWrap: "anywhere" }}>{c.note}</div>}
          <div style={{ fontSize: 14.5, color: "#8a8a99", lineHeight: 1.45, margin: "9px 0" }}>
            {c.amount < 0
              ? `Approving takes this off your job. Your new total would be ${usd(total + c.amount)}.`
              : `${orgName} won't do this extra work until you approve it. Your new total would be ${usd(total + c.amount)}.`}
          </div>
          <input
            className="in"
            value={names[c.id] ?? defaultName}
            onChange={(e) => setNames({ ...names, [c.id]: e.target.value })}
            placeholder="Type your full name"
            aria-label={`Your full name, to approve ${c.title}`}
            autoComplete="name"
            maxLength={100}
            style={{ fontSize: 18 }}
          />
          <button className="btn glow-green" onClick={() => void answer(c, "approve")} disabled={!!busy || !!done}>
            <Icon name="check" size={17} /> {busy === c.id ? "Saving…" : `Approve ${coAmountText(c.amount)}`}
          </button>
          <button className="btn ghost" onClick={() => void answer(c, "decline")} disabled={!!busy || !!done} style={{ marginTop: 9 }}>
            No thanks, don&apos;t do this
          </button>
        </div>
      ))}

      {done && <div role="status" style={{ padding: "9px 11px", borderRadius: 8, background: "#0d2a1a", border: "1px solid #1f8f55", fontSize: 15, color: "#3ee08f", marginBottom: approved.length ? 12 : 0 }}>{done}</div>}
      {error && <div role="alert" style={{ padding: "8px 10px", borderRadius: 8, background: "#3a0d0d", border: "1px solid #C00000", fontSize: 14, color: "#ff8888", marginBottom: approved.length ? 12 : 0 }}>{error}</div>}

      {approved.length > 0 && pending.length > 0 && <div style={{ fontSize: 14, color: "#8a8a99", textTransform: "uppercase", letterSpacing: ".08em", marginBottom: 6 }}>Already approved</div>}
      {approved.map((c) => (
        <div key={c.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", fontSize: 15.5 }}>
          <span style={{ minWidth: 0 }}>
            <span style={{ color: "#3ee08f" }}>✓</span> {c.title}
            {c.decided_at && !Number.isNaN(Date.parse(c.decided_at)) && <span style={{ color: "#8a8a99", fontSize: 14.5 }}> · {new Date(c.decided_at).toLocaleDateString()}</span>}
          </span>
          <span style={{ fontFamily: "Oswald, sans-serif", whiteSpace: "nowrap" }}>{coAmountText(c.amount)}</span>
        </div>
      ))}
      {approved.length > 0 && <div style={{ fontSize: 14.5, color: "#8a8a99", marginTop: 6 }}>Included in your total.</div>}
    </div>
  );
}
