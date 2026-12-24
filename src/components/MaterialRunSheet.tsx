"use client";
/**
 * Material run: one shopping list for a day's scheduled jobs, so the owner
 * makes one supply trip instead of one per job (2.0 roadmap). The list is
 * lib/material-run.ts materialRun over each job's Guide shop list (accepted
 * option only, minus what was already checked off on the job).
 *
 * Picked up (2026-12-17): each line has a checkbox, and "Mark all picked up"
 * (per job too, when the run covers several) ticks the whole list. Ticks are
 * the job's Guide `checkedShop` keys, written with patchBlob, so a multi-day
 * job's run stops showing on later days and the Guide tab agrees. The
 * "Already picked up" list unticks.
 */
import { useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { materialRun, runText, keysByJob, nextCheckedShop, type RunJob, type RunLine } from "@/lib/material-run";
import { patchBlob, SKIP } from "@/lib/job-write-client";
import { Icon } from "./Icon";

const fill = (str: string, vars: Record<string, string | number>) =>
  str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

export function MaterialRunSheet({ jobs, dayLabel, onClose }: {
  jobs: RunJob[];
  dayLabel: string;
  onClose: () => void;
}) {
  const run = useMemo(() => materialRun(jobs), [jobs]);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showPicked, setShowPicked] = useState(false);
  const title = fill(t("run.title"), { day: dayLabel });

  /** Tick (on) or untick these lines on every job they came from. */
  const mark = async (lines: RunLine[], on: boolean) => {
    if (busy || !lines.length) return;
    setBusy(true);
    const results = await Promise.all([...keysByJob(lines)].map(([jobId, keys]) =>
      patchBlob(jobId, (b) => {
        const next = nextCheckedShop(b.checkedShop, keys, on);
        return next ? { checkedShop: next } : SKIP;
      })));
    setBusy(false);
    if (results.some((r) => !r.ok)) useStore.getState().showToast(t("run.saveFailed"), "error");
  };
  /** The open lines, cut down to one job's share. */
  const linesFor = (jobId: string) => run.lines
    .map((l) => ({ ...l, refs: l.refs.filter((r) => r.job === jobId) }))
    .filter((l) => l.refs.length);
  const openJobs = jobs.filter((j) => linesFor(j.id).length);

  const copy = async () => {
    const text = runText(run, title);
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ title, text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Share sheet dismissed, or no clipboard: nothing to do.
      if (!navigator.share) useStore.getState().showToast(t("run.copyFailed"), "error");
    }
  };

  let trade = "";
  return (
    <div className="sheet-overlay" style={{ zIndex: 9990 }} onClick={onClose}>
      <div className="sheet cd" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()} style={{ maxHeight: "85dvh", overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
          <Icon name="cart" size={20} />
          <h3 style={{ flex: 1, margin: 0, fontFamily: "Oswald, sans-serif", fontSize: 19, textTransform: "uppercase" }}>{title}</h3>
          <button className="bo" onClick={onClose} aria-label={t("common.close")} style={{ padding: "4px 8px" }}><Icon name="close" size={16} /></button>
        </div>
        {run.lines.length === 0 ? (
          <div className="dim" style={{ fontSize: 14, padding: "12px 0" }}>{t("run.empty")}</div>
        ) : (
          <>
            <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>
              {fill(t("run.sub"), { n: run.jobs })}{run.total > 0 ? ` · ${fill(t("run.about"), { amt: Math.round(run.total) })}` : ""}
            </div>
            {run.lines.map((l) => {
              const head = l.trade !== trade ? (trade = l.trade) : "";
              return (
                <div key={`${l.trade}|${l.n}`}>
                  {head && <div className="seclabel" style={{ marginTop: 10 }}>{head}</div>}
                  <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 0", borderBottom: "1px solid var(--color-border-dark)", fontSize: 14.5 }}>
                    <button className="bo" disabled={busy} onClick={() => mark([l], true)} aria-label={fill(t("run.markOne"), { item: l.n })}
                      style={{ width: 26, height: 26, padding: 0, flexShrink: 0 }} />
                    <span style={{ minWidth: 34, fontWeight: 600 }}>{l.qty !== 1 ? `${l.qty}×` : ""}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      {l.n}
                      {l.jobs.length > 1 && <div className="dim" style={{ fontSize: 12 }}>{l.jobs.join(" · ")}</div>}
                    </span>
                    {l.c > 0 && <span className="dim">${Math.round(l.c)}</span>}
                  </div>
                </div>
              );
            })}
            <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{t("run.tapHint")}</div>
            <button className="bg" disabled={busy} onClick={() => mark(run.lines, true)} style={{ width: "100%", marginTop: 14 }}>
              <Icon name="check" size={15} /> {t("run.markAll")}
            </button>
            {openJobs.length > 1 && openJobs.map((j) => (
              <button key={j.id} className="bo" disabled={busy} onClick={() => mark(linesFor(j.id), true)} style={{ width: "100%", marginTop: 8 }}>
                {fill(t("run.markJob"), { job: (j.property || "").trim() || "Job" })}
              </button>
            ))}
            <button className="bb" onClick={copy} style={{ width: "100%", marginTop: 8 }}>
              <Icon name="copy" size={15} /> {copied ? t("run.copied") : t("run.share")}
            </button>
          </>
        )}
        {run.pickedUp.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="row" style={{ alignItems: "center" }}>
              <button className="bo" onClick={() => setShowPicked((v) => !v)} style={{ flex: 1, textAlign: "left" }}>
                {fill(t("run.pickedSection"), { n: run.pickedUp.length })}
              </button>
              {showPicked && (
                <button className="bo" disabled={busy} onClick={() => mark(run.pickedUp, false)} style={{ marginLeft: 8 }}>{t("run.undoAll")}</button>
              )}
            </div>
            {showPicked && run.pickedUp.map((l) => (
              <div key={`p|${l.trade}|${l.n}`} style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 0", borderBottom: "1px solid var(--color-border-dark)", fontSize: 14 }}>
                <button className="bg" disabled={busy} onClick={() => mark([l], false)} aria-label={fill(t("run.unmarkOne"), { item: l.n })}
                  style={{ width: 26, height: 26, padding: 0, flexShrink: 0 }}><Icon name="check" size={14} /></button>
                <span className="dim" style={{ flex: 1, minWidth: 0, textDecoration: "line-through" }}>
                  {l.qty !== 1 ? `${l.qty}× ` : ""}{l.n}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
