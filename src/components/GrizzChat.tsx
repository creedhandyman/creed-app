"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { apiFetch } from "@/lib/api";
import { voiceRecorder } from "@/lib/voice-recorder";
import { t, getLang } from "@/lib/i18n";
import { goWithIntent } from "@/lib/nav-intent";
import { useGrizz } from "@/lib/grizz/client";
import { useGrizzUi } from "@/lib/grizz/ui";
import { coAmountText } from "@/lib/change-orders";
import { grizzNow, grizzPrompts } from "@/lib/grizz/prompts";
import type { WeekGrid } from "@/lib/grizz/week";
import { canSpeak, primeVoice, setVoiceOn, turnText, voiceOn } from "@/lib/grizz/speak";
import { NEURAL_MB, checkNeural, declineNeural, getNeural, neuralChoice, neuralSupported, primeNeural, sayAnswer, stopAllSpeech, useNeuralVoice } from "@/lib/grizz/neural-voice";
import { MAX_USER_CHARS, actionDates, displayItems, parseReply, type ActionState, type JobLabel } from "@/lib/grizz/turn";
import { Icon } from "./Icon";
import Grizz, { GrizzFace } from "./Grizz";
import AiNote from "./AiNote";
import { usd } from "@/lib/money";

interface Props {
  onClose: () => void;
  setPage: (p: string) => void;
  /** Opens the "How Creed works" guide (the old Ask Grizz). */
  openGuide: () => void;
  /** The screen the chat was opened over (its ready-made questions follow it). */
  page?: string;
  opsTab?: string | null;
}

const GOLD = "#f5b400";

/** `**bold**` → <b>; everything else as typed (line breaks kept by pre-wrap). */
function Rich({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((p, i) => (i % 2 === 1 ? <b key={i}>{p}</b> : <span key={i}>{p}</span>))}</>;
}

const GREEN = "#1e9e5a";

/** "09:00" / "14:30" → "9:00 AM" / "2:30 PM"; anything else as written. */
function niceTime(v: unknown): string {
  const m = typeof v === "string" ? v.trim().match(/^(\d{1,2}):(\d{2})$/) : null;
  if (!m) return typeof v === "string" ? v.trim().slice(0, 20) : "";
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** The days of a visit in plain words: "Thu, Dec 4" or "Thu, Dec 4 to Sat, Dec 6 (3 days)". */
function niceDates(days: string[]): string {
  const f = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(getLang() === "es" ? "es" : "en-US", { weekday: "short", month: "short", day: "numeric" });
  if (!days.length) return "";
  const run = days.every((d, i) => i === 0 || new Date(`${d}T12:00:00Z`).getTime() - new Date(`${days[i - 1]}T12:00:00Z`).getTime() === 86_400_000);
  if (days.length > 2 && run) return `${f(days[0])} ${t("grizzChat.act.to")} ${f(days[days.length - 1])} (${days.length} ${t("grizzChat.act.days")})`;
  return days.map(f).join(", ");
}

interface CardProps {
  name: string;
  input: Record<string, unknown>;
  state: ActionState;
  job?: JobLabel;
  /** plan_week: the plan this phone built (what Confirm will write). */
  week?: WeekGrid;
  /** The job to open once it is done (a new lead's comes from the result). */
  jobId?: string;
  /** This card's answer so far, when several cards are waiting. */
  choice?: boolean;
  working: boolean;
  locked: boolean;
  onDecide: (yes: boolean) => void;
  onOpen: () => void;
}

/**
 * One action Grizz wants to take, spelled out before anything happens. Who
 * and where come from the server's own read of the job; the rest is exactly
 * what will be sent if they tap Confirm.
 */
/** The week a plan covers, stop by stop: day → tech → stops in route order. */
function WeekRows({ week }: { week: WeekGrid }) {
  const counts = [
    week.newJobs ? `${t("disp.bookNew")} ${week.newJobs} ${t("disp.newJobs")}` : "",
    week.moved ? `${t("disp.move")} ${week.moved} ${t("disp.bookedVisits")}` : "",
    week.retimed ? `${t("disp.setTimes")} ${week.retimed} ${t("disp.bookedVisits")}` : "",
  ].filter(Boolean).join(" · ");
  const list = (title: string, rows: string[]) => rows.length > 0 && (
    <div style={{ marginTop: 10, fontSize: 14.5, lineHeight: 1.45 }}>
      <b>{title}</b>
      {rows.map((r, i) => <div key={i} className="dim" style={{ overflowWrap: "anywhere" }}>{r}</div>)}
    </div>
  );
  return (
    <div>
      <div style={{ fontSize: 15.5, fontWeight: 600, lineHeight: 1.4, marginTop: 2 }}>{counts}</div>
      <div className="dim" style={{ fontSize: 14, lineHeight: 1.4, marginTop: 2 }}>{week.crew.join(", ")} · {week.hours}{week.miles ? ` · ${week.miles} ${t("grizzChat.act.weekMi")}` : ""}</div>
      {week.days.map((d) => (
        <div key={d.day} style={{ marginTop: 12 }}>
          <div style={{ fontFamily: "Oswald, sans-serif", fontWeight: 600, fontSize: 16, letterSpacing: ".04em", textTransform: "uppercase", borderBottom: "1px solid var(--color-border-dark)", paddingBottom: 3 }}>{niceDates([d.day])}</div>
          {d.techs.map((tech, i) => (
            <div key={i} style={{ marginTop: 7 }}>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: GOLD }}>{tech.name}{tech.miles ? <span className="dim" style={{ fontWeight: 400 }}> · {tech.miles} {t("grizzChat.act.weekMi")}</span> : null}</div>
              {tech.stops.map((s, k) => (
                <div key={k} style={{ display: "flex", gap: 8, fontSize: 15, lineHeight: 1.4, marginTop: 4 }}>
                  <span style={{ flexShrink: 0, minWidth: 74, fontVariantNumeric: "tabular-nums" }}>{s.time}</span>
                  <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    {s.address}
                    {s.isNew && <span style={{ marginLeft: 6, fontSize: 12, fontWeight: 700, color: GREEN, border: `1px solid ${GREEN}`, borderRadius: 6, padding: "0 5px", whiteSpace: "nowrap" }}>{t("grizzChat.act.weekNew")}</span>}
                    {(s.customer || s.with.length > 0 || s.part) && (
                      <span className="dim" style={{ display: "block", fontSize: 13.5 }}>
                        {[s.customer, s.part ? `${t("grizzChat.act.weekDay")} ${s.part}` : "", s.with.length ? `${t("grizzChat.act.weekWith")} ${s.with.join(", ")}` : ""].filter(Boolean).join(" · ")}
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
      {list(t("grizzChat.act.weekNoFit"), week.unplaced.map((u) => `${u.label} (${t("disp.why_" + u.reason)})`))}
      {list(t("grizzChat.act.weekNoMap"), week.noLocation)}
      {list(t("grizzChat.act.weekShort"), week.shortCrew.map((s) => `${s.label}: ${s.got}/${s.wanted}`))}
    </div>
  );
}

function ActionCard({ name, input, state, job, week, jobId, choice, working, locked, onDecide, onOpen }: CardProps) {
  const str = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const rows: [string, string][] = [];
  let title = t("grizzChat.act.update");
  let icon = "edit";
  if (name === "schedule_job") {
    title = t("grizzChat.act.schedule"); icon = "schedule";
    const days = niceDates(actionDates(input));
    rows.push([t("grizzChat.act.when"), `${days || "?"} · ${niceTime(input.time) || t("grizzChat.act.allDay")}`]);
    const crew = Array.isArray(input.crew) ? input.crew.filter((c): c is string => typeof c === "string").join(", ") : "";
    if (crew) rows.push([t("grizzChat.act.crew"), crew]);
    if (str(input.note)) rows.push([t("grizzChat.act.note"), str(input.note)]);
  } else if (name === "update_job") {
    const status = str(input.status, 20);
    title = status && str(input.note) ? t("grizzChat.act.update") : status ? t("grizzChat.act.status") : t("grizzChat.act.addNote");
    if (status) rows.push([t("grizzChat.act.newStatus"), `${job?.status ? `${t(`grizzChat.status.${job.status}`)} → ` : ""}${t(`grizzChat.status.${status}`)}`]);
    if (str(input.note)) rows.push([t("grizzChat.act.note"), str(input.note, 2000)]);
  } else if (name === "move_visit") {
    title = t("grizzChat.act.move"); icon = "schedule";
    rows.push([t("grizzChat.act.from"), niceDates(actionDates({ start_date: input.from_date })) || "?"]);
    rows.push([t("grizzChat.act.toDay"), `${niceDates(actionDates({ start_date: input.to_date })) || "?"}${niceTime(input.time) ? ` · ${niceTime(input.time)}` : ""}`]);
    const crew = Array.isArray(input.crew) ? input.crew.filter((c): c is string => typeof c === "string").join(", ") : "";
    rows.push([t("grizzChat.act.crew"), crew || t("grizzChat.act.same")]);
    if (!niceTime(input.time)) rows.push([t("grizzChat.act.time"), t("grizzChat.act.same")]);
  } else if (name === "add_lead") {
    title = t("grizzChat.act.lead"); icon = "clients";
    const where = [input.street, input.city, input.state, input.zip].map((v) => str(v, 120)).filter(Boolean).join(", ");
    if (str(input.phone)) rows.push([t("grizzChat.act.phone"), str(input.phone, 40)]);
    if (str(input.email)) rows.push([t("grizzChat.act.email"), str(input.email, 200)]);
    if (where) rows.push([t("grizzChat.act.address"), where]);
    rows.push([t("grizzChat.act.needs"), str(input.description, 600)]);
  } else if (name === "add_change_order") {
    title = t("grizzChat.act.co"); icon = "edit";
    const amt = Number(input.amount);
    rows.push([t("grizzChat.act.coWork"), str(input.title, 140)]);
    rows.push([t("grizzChat.act.coPrice"), Number.isFinite(amt) && amt !== 0 ? coAmountText(amt) : t("grizzChat.act.coNoPrice")]);
    if (Number(input.hours) > 0) rows.push([t("grizzChat.act.coHours"), String(Number(input.hours))]);
    if (Number(input.materials) > 0) rows.push([t("grizzChat.act.coMat"), usd(Number(input.materials))]);
    if (str(input.note)) rows.push([t("grizzChat.act.note"), str(input.note, 1000)]);
  } else if (name === "plan_week") {
    title = t("grizzChat.act.week"); icon = "schedule";
  } else if (name === "draft_quote") {
    title = t("grizzChat.act.draft"); icon = "quote";
    const answers = Array.isArray(input.answers) ? input.answers.filter((a) => a && typeof a === "object") as { answer?: unknown; skip?: unknown }[] : [];
    const given = answers.map((a) => str(a.answer, 120)).filter(Boolean);
    if (given.length) rows.push([t("grizzChat.act.answers"), given.join(" · ")]);
    if (input.skip_questions === true) rows.push([t("grizzChat.act.unknowns"), t("grizzChat.act.assume")]);
  }
  const tone = state === "done" ? GREEN : state === "pending" ? GOLD : "var(--color-dim)";
  const btn: React.CSSProperties = { flex: 1, fontSize: 16, padding: "11px 10px", minHeight: 46 };
  return (
    <div style={{ alignSelf: "stretch", border: `1.5px solid ${tone}`, borderRadius: 14, padding: "12px 14px", background: state === "pending" ? `${GOLD}12` : "transparent", opacity: state === "declined" ? 0.7 : 1 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <Icon name={icon} size={18} color={tone} />
        <b style={{ fontSize: 16, flex: 1 }}>{title}</b>
      </div>
      {name === "plan_week"
        ? (week ? <><div style={{ fontSize: 16, fontWeight: 600, lineHeight: 1.4 }}>{niceDates([week.from])}{week.to !== week.from ? ` – ${niceDates([week.to])}` : ""}</div><WeekRows week={week} /></> : <div className="dim" style={{ fontSize: 15 }}>{t("grizzChat.act.weekGone")}</div>)
        : <div style={{ fontSize: 16, fontWeight: 600, lineHeight: 1.4 }}>{name === "add_lead" ? str(input.customer_name, 120) : job?.customer || job?.address || t("grizzChat.act.thisJob")}</div>}
      {job?.customer && job.address && <div className="dim" style={{ fontSize: 14.5, lineHeight: 1.4 }}>{job.address}</div>}
      {rows.map(([k, v], i) => (
        <div key={i} style={{ display: "flex", gap: 8, fontSize: 15.5, lineHeight: 1.45, marginTop: 6 }}>
          <span className="dim" style={{ flexShrink: 0, minWidth: 64 }}>{k}</span>
          <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{v}</span>
        </div>
      ))}
      {state === "pending" && (
        <>
          <div className="dim" style={{ fontSize: 13.5, marginTop: 8 }}>{name === "draft_quote" ? t("grizzChat.act.draftNote") : name === "plan_week" ? t("grizzChat.act.weekNote") : name === "add_change_order" ? t("grizzChat.act.coNote") : t("grizzChat.act.quiet")}</div>
          {working ? (
            <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 15.5 }}>
              <GrizzFace size={20} /><span>{choice === false ? t("grizzChat.act.cancelled") : name === "draft_quote" ? t("grizzChat.act.drafting") : t("grizzChat.act.working")}</span>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="bo" disabled={locked} onClick={() => onDecide(false)} style={{ ...btn, opacity: choice === true ? 0.45 : 1, borderColor: choice === false ? "#e2342f" : undefined }}>{t("grizzChat.act.cancel")}</button>
              <button className="bg" disabled={locked} onClick={() => onDecide(true)} style={{ ...btn, opacity: choice === false ? 0.45 : 1, outline: choice === true ? `2px solid ${GREEN}` : "none", outlineOffset: 2 }}>{t("grizzChat.act.confirm")}</button>
            </div>
          )}
        </>
      )}
      {state !== "pending" && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10, fontSize: 15, color: tone, fontWeight: 600 }}>
          {state === "done" && <Icon name="check" size={16} color={GREEN} />}
          <span style={{ flex: 1 }}>{t(`grizzChat.act.${state}`)}</span>
          {state === "done" && jobId && (
            <button onClick={onOpen} style={{ background: "none", border: "none", color: "var(--color-primary)", fontSize: 15, fontWeight: 600, cursor: "pointer", padding: "4px 2px", textTransform: "none", letterSpacing: 0, fontFamily: "inherit" }}>{t("grizzChat.act.openJob")} ›</button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Ask Grizz — the chat (owner / manager). Grizz looks things up in the
 * business's records and links into the app. He can also propose an action
 * (schedule a job, add a note / set a status, draft a quote): it shows as a
 * card and runs only when they tap Confirm. The transcript and the step loop
 * live in lib/grizz/client.ts, the rules in lib/grizz/turn.ts. This file only
 * draws it.
 */
export default function GrizzChat({ onClose, setPage, openGuide, page, opsTab }: Props) {
  const darkMode = useStore((s) => s.darkMode);
  // The ready-made questions follow the tab the chat was opened on and what
  // is going on right now (lib/grizz/prompts.ts). Worked out once per opening,
  // so they don't shuffle under a thumb when the 15 s poll lands.
  const [prompts] = useState(() => {
    const st = useStore.getState();
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return grizzPrompts({ page, opsTab }, grizzNow({ jobs: st.jobs, timeEntries: st.timeEntries, schedule: st.schedule, today, hour: d.getHours() }));
  });
  const { messages, busy, acting, error, failedText, canResume, pending, choices, labels, plans, planning, send, decide, resume, reset } = useGrizz();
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
  }, [items.length, busy, error, pending.length]);

  // A question that failed goes back in the box so it isn't lost.
  useEffect(() => { if (error && failedText) setInput((cur) => cur || failedText); }, [error, failedText]);

  // Leaving with the mic open: stop it (the recorder's onstop frees the mic).
  useEffect(() => () => { try { rec.current?.state === "recording" && rec.current.stop(); } catch { /* */ } }, []);

  // Read answers aloud (this phone's own voice). Off until they turn it on.
  const [voice, setVoice] = useState(false);
  const [hasVoice, setHasVoice] = useState(false);
  useEffect(() => { setHasVoice(canSpeak()); setVoice(voiceOn()); void checkNeural(getLang()); return () => stopAllSpeech(); }, []);
  // The smoother voice (a one-time download they ask for; then it runs on the phone).
  const hd = useNeuralVoice();
  const [hdAsk, setHdAsk] = useState(false);
  useEffect(() => { setHdAsk(neuralSupported() && neuralChoice() === ""); }, []);
  const getHd = async () => {
    setHdAsk(false);
    const got = await getNeural(getLang());
    useStore.getState().showToast(t(got ? "grizzChat.hdReady" : "grizzChat.hdFail"), got ? "success" : "warning");
    if (!got) setHdAsk(true);
  };
  // Only answers that arrive while the chat is open are read, each once.
  const spoken = useRef(messages.length);
  useEffect(() => {
    if (busy) return;
    const fresh = messages.length > spoken.current;
    spoken.current = messages.length;
    const last = messages[messages.length - 1];
    if (!fresh || !voice || !last || last.role !== "assistant") return;
    void sayAnswer(turnText(last.content), getLang());
  }, [busy, messages, voice]);

  const ask = (text: string) => {
    if (busy || !text.trim()) return;
    setInput("");
    stopAllSpeech();
    if (voice) { primeVoice(); primeNeural(); }
    void send(text, getLang());
  };

  // Opened with a question (Home's "Today's brief"): send it, unless cards
  // are waiting (a new message would cancel them).
  useEffect(() => {
    const q = useGrizzUi.getState().takeAsk();
    const s = useGrizz.getState();
    if (q && !s.busy && !s.pending.length) void s.send(q, getLang());
  }, []);

  const toggleMic = async () => {
    if (mic === "busy") return;
    if (mic === "rec") { try { rec.current?.stop(); } catch { setMic("idle"); } return; }
    stopAllSpeech();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = voiceRecorder(stream);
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
          {/* Tap him for a hop and a one-liner, like everywhere else he shows up. */}
          <Grizz pose="point" size={30} chatty bubbleAlign="left" bubbleBelow style={{ flexShrink: 0 }} />
          <h3 style={{ fontFamily: "Oswald, sans-serif", fontSize: 20, color: GOLD, margin: 0, textTransform: "uppercase", letterSpacing: ".05em", flex: 1 }}>
            {t("more.askGrizz")}
          </h3>
          {items.length > 0 && (
            <button className="bo" onClick={() => { stopAllSpeech(); reset(); setInput(""); }} style={{ fontSize: 14, padding: "6px 11px" }}>{t("grizzChat.newChat")}</button>
          )}
          {hasVoice && (
            <button
              onClick={() => { const on = !voice; setVoice(on); setVoiceOn(on); if (on) primeVoice(); else stopAllSpeech(); useStore.getState().showToast(t(on ? "grizzChat.voiceOn" : "grizzChat.voiceOff"), "info"); }}
              aria-pressed={voice}
              aria-label={t("grizzChat.voice")}
              title={t("grizzChat.voice")}
              style={{ background: voice ? `${GOLD}24` : "transparent", border: `1px solid ${voice ? GOLD : "transparent"}`, borderRadius: 10, cursor: "pointer", padding: 6, display: "flex" }}
            >
              <Icon name={voice ? "sound" : "soundOff"} size={20} color={voice ? GOLD : "var(--color-dim)"} />
            </button>
          )}
          <button onClick={onClose} aria-label={t("guide.close")} style={{ background: "transparent", border: "none", cursor: "pointer", padding: 6, display: "flex" }}>
            <Icon name="close" size={22} color="var(--color-dim)" />
          </button>
        </div>

        {/* The smoother voice: offered once, only while read-aloud is on. */}
        {voice && (hd.status === "downloading" || (hdAsk && hd.status !== "ready")) && (
          <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", border: `1px solid ${GOLD}66`, background: `${GOLD}12`, borderRadius: 12, padding: "9px 12px", marginBottom: 10, fontSize: 14.5, lineHeight: 1.4 }}>
            {hd.status === "downloading" ? (
              <span role="status" style={{ flex: 1 }}>{t("grizzChat.hdGetting")} {hd.pct}%</span>
            ) : (
              <>
                <span style={{ flex: 1, minWidth: 180 }}>{t("grizzChat.hd").replace("{mb}", String(NEURAL_MB))}</span>
                <button className="bo" onClick={() => { declineNeural(); setHdAsk(false); }} style={{ fontSize: 14, padding: "7px 11px" }}>{t("grizzChat.hdNo")}</button>
                <button className="bb" onClick={() => void getHd()} style={{ fontSize: 14, padding: "7px 13px" }}>{t("grizzChat.hdGet")}</button>
              </>
            )}
          </div>
        )}

        {/* Messages */}
        <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingBottom: 6 }}>
          {items.length === 0 && !busy && (
            <div style={{ margin: "auto 0", textAlign: "center", padding: "8px 6px" }}>
              <div style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}><Grizz pose="wave" size={84} chatty bubbleBelow /></div>
              <div style={{ fontSize: 17, lineHeight: 1.5, maxWidth: 360, margin: "0 auto" }}>{t("grizzChat.greet")}</div>
              <div className="dim" style={{ fontSize: 14, marginTop: 6 }}>{t("grizzChat.readOnly")}</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 16 }}>
                <button onClick={() => ask(t("grizzChat.briefAsk"))} style={{ background: `${GOLD}24`, border: `1px solid ${GOLD}`, color: darkMode ? GOLD : "#7a5900", borderRadius: 999, padding: "9px 14px", fontSize: 15, fontWeight: 600, cursor: "pointer" }}>
                  {t("grizzChat.brief")}
                </button>
                {prompts.map((key) => (
                  <button key={key} onClick={() => ask(t(key))} style={{ background: "transparent", border: `1px solid ${GOLD}66`, color: GOLD, borderRadius: 999, padding: "9px 14px", fontSize: 15, cursor: "pointer" }}>
                    {t(key)}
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
            if (it.kind === "action") {
              const waiting = it.state === "pending" && pending.some((p) => p.id === it.id);
              return (
                <ActionCard
                  key={i} name={it.name} input={it.input} job={labels[it.id]} week={plans[it.id]?.grid} jobId={it.jobId}
                  // A card with nothing waiting behind it (the chat moved on) can't be answered.
                  state={it.state === "pending" && !waiting ? "declined" : it.state}
                  choice={choices[it.id]} working={waiting && acting} locked={busy}
                  onDecide={(yes) => void decide(it.id, yes, getLang())}
                  onOpen={() => { if (it.jobId) goWithIntent(setPage, { page: "jobs", jobId: it.jobId }); }}
                />
              );
            }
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

          {busy && !acting && (
            <div role="status" style={{ ...bubble(false), display: "flex", alignItems: "center", gap: 8 }}>
              <GrizzFace size={20} /><span className="dim">{planning ? `${t("grizzChat.planning")}${planning.of > 1 ? ` ${t("grizzChat.locating")} ${planning.done}/${planning.of}` : ""}` : t("grizzChat.thinking")}</span>
            </div>
          )}

          {error && !busy && (
            <div role="alert" style={{ alignSelf: "stretch", border: "1px solid rgba(226,52,47,.45)", background: "rgba(226,52,47,.08)", borderRadius: 12, padding: "10px 12px", fontSize: 15, lineHeight: 1.5 }}>
              {t(`grizzChat.err.${error}`)}
              {error !== "no_access" && error !== "daily_limit" && error !== "too_long" && error !== "act_unknown" && (failedText || canResume) && (
                <div style={{ marginTop: 8 }}>
                  <button className="bo" onClick={() => (failedText ? ask(failedText) : void resume(getLang()))} style={{ fontSize: 14, padding: "6px 12px" }}>{t("grizzChat.tryAgain")}</button>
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
