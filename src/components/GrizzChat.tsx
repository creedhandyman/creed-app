"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { apiFetch } from "@/lib/api";
import { t, getLang } from "@/lib/i18n";
import { goWithIntent } from "@/lib/nav-intent";
import { useGrizz } from "@/lib/grizz/client";
import { MAX_USER_CHARS, displayItems, parseReply } from "@/lib/grizz/turn";
import { Icon } from "./Icon";
import Grizz, { GrizzFace } from "./Grizz";
import AiNote from "./AiNote";

interface Props {
  onClose: () => void;
  setPage: (p: string) => void;
  /** Opens the "How Creed works" guide (the old Ask Grizz). */
  openGuide: () => void;
}

const GOLD = "#f5b400";

/** `**bold**` → <b>; everything else as typed (line breaks kept by pre-wrap). */
function Rich({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((p, i) => (i % 2 === 1 ? <b key={i}>{p}</b> : <span key={i}>{p}</span>))}</>;
}

/**
 * Ask Grizz — the chat (owner / manager). Phase 1 is read-only: Grizz looks
 * things up in the business's records and links into the app; he can't change
 * anything. The transcript and the step loop live in lib/grizz/client.ts, the
 * rules in lib/grizz/turn.ts. This file only draws it.
 */
export default function GrizzChat({ onClose, setPage, openGuide }: Props) {
  const darkMode = useStore((s) => s.darkMode);
  const { messages, busy, error, failedText, send, reset } = useGrizz();
  const [input, setInput] = useState("");
  const [mic, setMic] = useState<"idle" | "rec" | "busy">("idle");
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const items = useMemo(() => displayItems(messages), [messages]);

  // Keep the newest line in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [items.length, busy, error]);

  // A question that failed goes back in the box so it isn't lost.
  useEffect(() => { if (error && failedText) setInput((cur) => cur || failedText); }, [error, failedText]);

  // Leaving with the mic open: stop it (the recorder's onstop frees the mic).
  useEffect(() => () => { try { rec.current?.state === "recording" && rec.current.stop(); } catch { /* */ } }, []);

  const ask = (text: string) => {
    if (busy || !text.trim()) return;
    setInput("");
    void send(text, getLang());
  };

  const toggleMic = async () => {
    if (mic === "busy") return;
    if (mic === "rec") { try { rec.current?.stop(); } catch { setMic("idle"); } return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream);
      chunks.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const type = r.mimeType || "audio/webm";
        const blob = new Blob(chunks.current, { type });
        if (blob.size < 1024) { setMic("idle"); return; }
        setMic("busy");
        try {
          const fd = new FormData();
          fd.append("audio", blob, type.includes("mp4") ? "grizz.mp4" : "grizz.webm");
          const res = await apiFetch("/api/transcribe", { method: "POST", body: fd });
          const data = res.ok ? await res.json().catch(() => ({})) : {};
          const said = typeof data.text === "string" ? data.text.trim() : "";
          if (said) setInput((cur) => `${cur.trim()} ${said}`.trim().slice(0, MAX_USER_CHARS));
          else useStore.getState().showToast(t("grizzChat.micFail"), "warning");
        } catch {
          useStore.getState().showToast(t("grizzChat.micFail"), "warning");
        }
        setMic("idle");
      };
      r.start();
      rec.current = r;
      setMic("rec");
    } catch {
      useStore.getState().showToast(t("grizzChat.micDenied"), "warning");
    }
  };

  const line = darkMode ? "var(--color-border-dark)" : "var(--color-border-light)";
  const grizzBg = darkMode ? "#12121a" : "#f0f2f5";
  const bubble = (mine: boolean): React.CSSProperties => ({
    alignSelf: mine ? "flex-end" : "flex-start",
    maxWidth: "88%",
    padding: "10px 14px",
    borderRadius: mine ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
    background: mine ? "var(--color-primary)" : grizzBg,
    color: mine ? "#fff" : undefined,
    border: mine ? "none" : `1px solid ${line}`,
    fontSize: 16, lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
  });

  return (
    <div className="sheet-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label={t("more.askGrizz")}>
      <div className="sheet cd" onClick={(e) => e.stopPropagation()} style={{ display: "flex", flexDirection: "column", height: "88dvh", overflow: "hidden" }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexShrink: 0 }}>
          <Grizz pose="point" size={30} />
          <h3 style={{ fontFamily: "Oswald, sans-serif", fontSize: 20, color: GOLD, margin: 0, textTransform: "uppercase", letterSpacing: ".05em", flex: 1 }}>
            {t("more.askGrizz")}
          </h3>
          {items.length > 0 && (
            <button className="bo" onClick={() => { reset(); setInput(""); }} style={{ fontSize: 14, padding: "6px 11px" }}>{t("grizzChat.newChat")}</button>
          )}
          <button onClick={onClose} aria-label={t("guide.close")} style={{ background: "transparent", border: "none", cursor: "pointer", padding: 6, display: "flex" }}>
            <Icon name="close" size={22} color="var(--color-dim)" />
          </button>
        </div>

        {/* Messages */}
        <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingBottom: 6 }}>
          {items.length === 0 && !busy && (
            <div style={{ margin: "auto 0", textAlign: "center", padding: "8px 6px" }}>
              <div style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}><Grizz pose="wave" size={84} /></div>
              <div style={{ fontSize: 17, lineHeight: 1.5, maxWidth: 360, margin: "0 auto" }}>{t("grizzChat.greet")}</div>
              <div className="dim" style={{ fontSize: 14, marginTop: 6 }}>{t("grizzChat.readOnly")}</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 16 }}>
                {[1, 2, 3, 4].map((n) => (
                  <button key={n} onClick={() => ask(t(`grizzChat.chip${n}`))} style={{ background: "transparent", border: `1px solid ${GOLD}66`, color: GOLD, borderRadius: 999, padding: "9px 14px", fontSize: 15, cursor: "pointer" }}>
                    {t(`grizzChat.chip${n}`)}
                  </button>
                ))}
              </div>
              <button onClick={openGuide} style={{ background: "none", border: "none", color: "var(--color-primary)", fontSize: 15, cursor: "pointer", marginTop: 18, padding: 6, display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Icon name="info" size={16} color="var(--color-primary)" />{t("grizzChat.howCreed")}
              </button>
            </div>
          )}

          {items.map((it, i) => {
            if (it.kind === "user") return <div key={i} style={bubble(true)}>{it.text}</div>;
            if (it.kind === "step") {
              return (
                <div key={i} className="dim" style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: 6, fontSize: 13.5, padding: "0 4px" }}>
                  <Icon name="search" size={14} color="var(--color-dim)" />
                  <span>{t("grizzChat.checked")} {[...new Set(it.tools.map((n) => t(`grizzChat.tool.${n}`)))].join(", ")}</span>
                </div>
              );
            }
            return (
              <div key={i} style={bubble(false)}>
                {parseReply(it.text).map((p, j) => p.t === "text"
                  ? <Rich key={j} text={p.text} />
                  : (
                    // An inline text link (wraps mid-sentence like the words
                    // around it), not a pill: a pill jumps to its own line.
                    <button key={j} onClick={() => goWithIntent(setPage, p.intent)} style={{ display: "inline", background: `${GOLD}24`, border: "none", borderBottom: `1.5px solid ${GOLD}`, color: darkMode ? GOLD : "#7a5900", borderRadius: "5px 5px 0 0", padding: "1px 5px", margin: 0, fontFamily: "inherit", fontSize: "inherit", lineHeight: "inherit", fontWeight: 600, textTransform: "none", letterSpacing: 0, cursor: "pointer", whiteSpace: "normal", textAlign: "left", WebkitBoxDecorationBreak: "clone", boxDecorationBreak: "clone" }}>
                      {p.label} ›
                    </button>
                  ))}
              </div>
            );
          })}

          {busy && (
            <div role="status" style={{ ...bubble(false), display: "flex", alignItems: "center", gap: 8 }}>
              <GrizzFace size={20} /><span className="dim">{t("grizzChat.thinking")}</span>
            </div>
          )}

          {error && !busy && (
            <div role="alert" style={{ alignSelf: "stretch", border: "1px solid rgba(226,52,47,.45)", background: "rgba(226,52,47,.08)", borderRadius: 12, padding: "10px 12px", fontSize: 15, lineHeight: 1.5 }}>
              {t(`grizzChat.err.${error}`)}
              {failedText && error !== "no_access" && error !== "daily_limit" && error !== "too_long" && (
                <div style={{ marginTop: 8 }}>
                  <button className="bo" onClick={() => ask(failedText)} style={{ fontSize: 14, padding: "6px 12px" }}>{t("grizzChat.tryAgain")}</button>
                </div>
              )}
              {error === "too_long" && (
                <div style={{ marginTop: 8 }}>
                  <button className="bo" onClick={() => reset()} style={{ fontSize: 14, padding: "6px 12px" }}>{t("grizzChat.newChat")}</button>
                </div>
              )}
            </div>
          )}
        </div>

        <AiNote text={t("grizzChat.note")} face={false} style={{ margin: "6px 0", flexShrink: 0 }} />

        {/* Ask box */}
        <div style={{ display: "flex", gap: 6, flexShrink: 0, alignItems: "center" }}>
          <button
            onClick={toggleMic}
            disabled={mic === "busy" || busy}
            aria-label={mic === "rec" ? t("grizzChat.micStop") : t("grizzChat.mic")}
            style={{ width: 46, height: 46, flexShrink: 0, borderRadius: 12, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", background: mic === "rec" ? "rgba(226,52,47,.18)" : "transparent", border: `1px solid ${mic === "rec" ? "#e2342f" : line}`, opacity: mic === "busy" ? 0.5 : 1 }}
          >
            <Icon name={mic === "rec" ? "close" : "mic"} size={20} color={mic === "rec" ? "#e2342f" : "var(--color-dim)"} />
          </button>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value.slice(0, MAX_USER_CHARS))}
            onKeyDown={(e) => { if (e.key === "Enter") ask(input); }}
            placeholder={mic === "rec" ? t("grizzChat.listening") : mic === "busy" ? t("grizzChat.transcribing") : t("grizzChat.ph")}
            aria-label={t("grizzChat.ph")}
            enterKeyHint="send"
            style={{ flex: 1, minWidth: 0, fontSize: 16, padding: "12px 14px" }}
          />
          <button
            className="bb"
            onClick={() => ask(input)}
            disabled={busy || !input.trim()}
            aria-label={t("grizzChat.send")}
            style={{ width: 50, height: 46, flexShrink: 0, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: busy || !input.trim() ? 0.5 : 1 }}
          >
            <Icon name="send" size={20} color="#fff" />
          </button>
        </div>
      </div>
    </div>
  );
}
