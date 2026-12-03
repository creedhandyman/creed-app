"use client";
/**
 * Quoted vs actual so far on a job: an hours bar and a materials bar that turn
 * amber before the job goes over and red once it has. All the rules are in
 * lib/job-margin.ts; this only draws them.
 *
 * `compact` = the slim pair on a job card. `showMoney` (owner / manager) adds
 * the "left after labor and materials" line on the job screen.
 */
import Icon from "./Icon";
import { t } from "@/lib/i18n";
import { formatHours } from "@/lib/dates";
import type { JobMargin, Meter, MeterState } from "@/lib/job-margin";

const COLOR: Record<MeterState, string> = {
  none: "var(--color-dim)",
  ok: "var(--color-success)",
  warn: "var(--color-warning)",
  over: "var(--color-accent-red)",
};
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const hrs = (n: number) => `${Math.round(n * 10) / 10}`;

function Bar({ m, height }: { m: Meter; height: number }) {
  return (
    <div
      role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, m.ratio) * 100)}
      style={{ height, borderRadius: height, background: "color-mix(in srgb, currentColor 16%, transparent)", color: COLOR[m.state], overflow: "hidden" }}
    >
      <div style={{ width: `${Math.min(100, Math.max(m.actual > 0 ? 3 : 0, m.ratio * 100))}%`, height: "100%", borderRadius: height, background: "currentColor" }} />
    </div>
  );
}

export default function JobMarginBars({ m, compact, showMoney }: { m: JobMargin; compact?: boolean; showMoney?: boolean }) {
  if (!m.show) return null;
  const meters: { key: string; label: string; m: Meter; text: string }[] = [];
  if (m.hours.state !== "none") meters.push({ key: "h", label: t("common.hours"), m: m.hours, text: t("margin.hoursOf").replace("{a}", hrs(m.hours.actual)).replace("{q}", hrs(m.hours.quoted)) });
  if (m.materials.state !== "none") meters.push({ key: "m", label: t("qf.materials"), m: m.materials, text: t("margin.of").replace("{a}", usd(m.materials.actual)).replace("{q}", usd(m.materials.quoted)) });
  if (!meters.length) return null;

  const flag = m.state === "over" ? t("margin.over") : m.state === "warn" ? t("margin.heading") : "";

  if (compact) {
    return (
      <div style={{ marginTop: 9 }}>
        <div style={{ display: "flex", gap: 12 }}>
          {meters.map((x) => (
            <div key={x.key} style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 13, marginBottom: 4 }}>
                <span className="dim" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.label}</span>
                <span style={{ fontFamily: "Oswald", whiteSpace: "nowrap", color: x.m.state === "ok" ? undefined : COLOR[x.m.state] }}>{x.text}</span>
              </div>
              <Bar m={x.m} height={6} />
            </div>
          ))}
        </div>
        {flag && (
          <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 6, fontSize: 13.5, fontWeight: 600, color: COLOR[m.state] }}>
            <Icon name="alert" size={13} /> {flag}
          </div>
        )}
      </div>
    );
  }

  const notes: string[] = [];
  if (m.hours.state === "over") notes.push(t("margin.hoursOver").replace("{n}", formatHours(m.hours.actual - m.hours.quoted)));
  else if (m.pace && m.projectedHrs != null) notes.push(t("margin.pace").replace("{p}", hrs(m.projectedHrs)).replace("{d}", String(m.tasksDone)).replace("{n}", String(m.tasksTotal)));
  else if (m.hours.state === "warn") notes.push(t("margin.hoursWarn").replace("{pct}", String(Math.round(m.hours.ratio * 100))));
  if (m.materials.state === "over") notes.push(t("margin.matOver").replace("{n}", usd(m.materials.actual - m.materials.quoted)));
  else if (m.materials.state === "warn") notes.push(t("margin.matWarn").replace("{pct}", String(Math.round(m.materials.ratio * 100))));

  return (
    <div style={{ paddingTop: 12 }}>
      <div className="sl" style={{ marginBottom: 7, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span>{t("margin.title")}</span>
        {flag && <span style={{ color: COLOR[m.state], fontWeight: 700 }}>{flag}</span>}
      </div>
      {meters.map((x) => (
        <div key={x.key} style={{ marginBottom: 9 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14.5, marginBottom: 4 }}>
            <span>{x.label}</span>
            <span style={{ fontFamily: "Oswald", color: x.m.state === "ok" ? undefined : COLOR[x.m.state] }}>
              {x.text} · {Math.round(x.m.ratio * 100)}%
            </span>
          </div>
          <Bar m={x.m} height={9} />
        </div>
      ))}
      {notes.map((n, i) => (
        <div key={i} style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 14.5, lineHeight: 1.4, color: COLOR[m.state], marginTop: 2 }}>
          <span style={{ paddingTop: 3, flexShrink: 0 }}><Icon name="alert" size={13} /></span> <span>{n}</span>
        </div>
      ))}
      {m.openHrs > 0 && (
        <div className="dim" style={{ fontSize: 14, marginTop: 4 }}>{t("margin.open").replace("{n}", formatHours(m.openHrs))}</div>
      )}
      {showMoney && m.profit != null && (
        <div style={{ fontSize: 14.5, marginTop: 6, lineHeight: 1.4 }}>
          {t("margin.left")}{" "}
          <b style={{ fontFamily: "Oswald", color: m.profit < 0 ? "var(--color-accent-red)" : "var(--color-money)" }}>{m.profit < 0 ? `-${usd(-m.profit)}` : usd(m.profit)}</b>{" "}
          <span className="dim">{t("margin.ofPrice").replace("{p}", usd(m.price))}</span>
          {m.unratedHrs > 0 && <div className="dim" style={{ fontSize: 14 }}>{t("margin.unrated").replace("{n}", formatHours(m.unratedHrs))}</div>}
        </div>
      )}
    </div>
  );
}
