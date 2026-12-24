"use client";
/**
 * Material run: one shopping list for a day's scheduled jobs, so the owner
 * makes one supply trip instead of one per job (2.0 roadmap). The list is
 * lib/material-run.ts materialRun over each job's Guide shop list (accepted
 * option only, minus what was already checked off on the job).
 */
import { useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { materialRun, runText, type RunJob } from "@/lib/material-run";
import { Icon } from "./Icon";
import { usd } from "@/lib/money";

const fill = (str: string, vars: Record<string, string | number>) =>
  str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

export function MaterialRunSheet({ jobs, dayLabel, onClose }: {
  jobs: RunJob[];
  dayLabel: string;
  onClose: () => void;
}) {
  const run = useMemo(() => materialRun(jobs), [jobs]);
  const [copied, setCopied] = useState(false);
  const title = fill(t("run.title"), { day: dayLabel });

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
              {fill(t("run.sub"), { n: run.jobs })}{run.total > 0 ? ` · ${fill(t("run.about"), { amt: usd(run.total) })}` : ""}
            </div>
            {run.lines.map((l) => {
              const head = l.trade !== trade ? (trade = l.trade) : "";
              return (
                <div key={`${l.trade}|${l.n}`}>
                  {head && <div className="seclabel" style={{ marginTop: 10 }}>{head}</div>}
                  <div style={{ display: "flex", gap: 8, padding: "6px 0", borderBottom: "1px solid var(--color-border-dark)", fontSize: 14.5 }}>
                    <span style={{ minWidth: 34, fontWeight: 600 }}>{l.qty !== 1 ? `${l.qty}×` : ""}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      {l.n}
                      {l.jobs.length > 1 && <div className="dim" style={{ fontSize: 12 }}>{l.jobs.join(" · ")}</div>}
                    </span>
                    {l.c > 0 && <span className="dim">{usd(l.c)}</span>}
                  </div>
                </div>
              );
            })}
            <button className="bb" onClick={copy} style={{ width: "100%", marginTop: 14 }}>
              <Icon name="copy" size={15} /> {copied ? t("run.copied") : t("run.share")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
