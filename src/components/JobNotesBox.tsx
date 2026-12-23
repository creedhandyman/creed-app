"use client";
/**
 * The job's notes box (Work mode's Notes tab and the job card). Each keystroke
 * is kept on the phone at once (lib/note-queue) and sent a moment later, so a
 * closed app or no signal loses nothing, and what the other phone wrote on the
 * same job is kept. Says under the box when a note is still waiting.
 */
import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { readBlob } from "@/lib/job-blob";
import { applyLocal, patchQuietly } from "@/lib/job-write-client";
import { flushNotes, mergeNote, onNotesChange, pendingNote, queueNote } from "@/lib/note-queue";
import { t } from "@/lib/i18n";
import type { Job } from "@/lib/types";

const noteOn = (jobs: Job[], jobId: string): string => {
  const n = readBlob(jobs.find((j) => j.id === jobId)?.rooms).jobNotes;
  return typeof n === "string" ? n : "";
};

export default function JobNotesBox({ jobId, placeholder, style }: { jobId: string; placeholder: string; style?: React.CSSProperties }) {
  const saved = useStore((s) => noteOn(s.jobs, jobId));
  const [value, setValue] = useState(() => pendingNote(jobId)?.text ?? saved);
  const [state, setState] = useState<"" | "waiting" | "lost">("");
  const base = useRef(pendingNote(jobId)?.base ?? saved);
  const now = useRef(value);
  const typing = useRef(false);
  const unkept = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (unkept.current) {
      // The phone's storage is full: straight to the job, or keep saying it's not saved.
      const text = now.current;
      const from = { base: base.current, text };
      const r = await patchQuietly(jobId, (b) => ({ jobNotes: mergeNote(from, typeof b.jobNotes === "string" ? b.jobNotes : "") }));
      if (!r.ok) return;
      base.current = text;
      if (now.current === text) { unkept.current = false; setState(""); }
      return;
    }
    if (!pendingNote(jobId)) return;
    await flushNotes().catch(() => 0);
    setState((s) => (s === "lost" ? s : pendingNote(jobId) ? "waiting" : ""));
  };
  /** The rest of the app shows the new text right away. */
  const onScreen = () => { if (pendingNote(jobId)) applyLocal(jobId, { jobNotes: now.current }); };
  const show = (v: string) => { now.current = v; setValue(v); };

  // Someone else's edit arrived while nobody is typing here: show it.
  const catchUp = () => {
    if (typing.current || pendingNote(jobId) || now.current !== base.current) return;
    base.current = noteOn(useStore.getState().jobs, jobId);
    show(base.current);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(catchUp, [saved, jobId]);

  useEffect(() => {
    if (pendingNote(jobId)) void send();
    const off = onNotesChange((sent) => {
      if (sent?.jobId === jobId) base.current = sent.text;
      if (!pendingNote(jobId)) setState((s) => (s === "lost" ? s : ""));
    });
    return () => { off(); if (timer.current) void send(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <textarea
        value={value}
        placeholder={placeholder}
        onFocus={() => { typing.current = true; }}
        onChange={(e) => {
          const v = e.target.value;
          show(v);
          unkept.current = !queueNote(jobId, v, base.current);
          setState(unkept.current ? "lost" : navigator.onLine === false ? "waiting" : "");
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => { timer.current = null; onScreen(); void send(); }, 600);
        }}
        onBlur={() => { typing.current = false; onScreen(); void send().then(catchUp); }}
        style={style}
      />
      {state && (
        <div role="status" style={{ fontSize: 12.5, marginTop: 4, color: state === "lost" ? "var(--color-accent-red)" : "#f5c451" }}>
          {t(state === "lost" ? "wv.noteLost" : "wv.noteWaiting")}
        </div>
      )}
    </div>
  );
}
