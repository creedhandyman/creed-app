"use client";
/**
 * The job's timeline (Jobs → a job → Timeline): what happened on this job and
 * when, newest first, with visits still ahead at the top. All the rules are in
 * lib/job-timeline.ts; this only draws them.
 */
import Icon from "./Icon";
import { t } from "@/lib/i18n";
import { timelineClock, timelineDays, type TimelineEvent, type TimelineKind } from "@/lib/job-timeline";

const LOOK: Record<TimelineKind, { icon: string; color: string }> = {
  created: { icon: "add", color: "#ff5fa2" },
  quote_sent: { icon: "send", color: "var(--color-primary)" },
  quote_viewed: { icon: "eye", color: "var(--color-primary)" },
  quote_followup: { icon: "refresh", color: "var(--color-primary)" },
  approved: { icon: "checkCircle", color: "var(--color-success)" },
  visit: { icon: "schedule", color: "var(--color-warning)" },
  shift: { icon: "time", color: "var(--color-success)" },
  photos: { icon: "camera", color: "var(--color-dim)" },
  receipt: { icon: "receipt", color: "var(--color-warning)" },
  invoice_sent: { icon: "doc", color: "#7c83ff" },
  paid: { icon: "money", color: "#b57bff" },
  review: { icon: "star", color: "#f5c542" },
  change_order: { icon: "edit", color: "var(--color-warning)" },
};

export default function JobTimeline({ events }: { events: TimelineEvent[] }) {
  if (!events.length) {
    return <div className="cd dim" style={{ padding: 16, fontSize: 15, textAlign: "center" }}>{t("jobs.timelineEmpty")}</div>;
  }
  const upcoming = events.filter((e) => e.upcoming);
  const past = events.filter((e) => !e.upcoming);

  const row = (e: TimelineEvent, i: number, showDate: boolean) => {
    const look = LOOK[e.kind];
    const when = showDate
      ? [new Date(e.at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }), timelineClock(e)].filter(Boolean).join(" · ")
      : timelineClock(e);
    return (
      <div key={`${e.kind}-${e.at}-${i}`} style={{ display: "flex", gap: 11, alignItems: "flex-start", padding: "9px 0" }}>
        <span aria-hidden style={{
          flexShrink: 0, width: 30, height: 30, borderRadius: 9, display: "grid", placeItems: "center",
          color: look.color, background: "color-mix(in srgb, currentColor 14%, transparent)",
        }}>
          <Icon name={look.icon} size={15} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15.5, fontWeight: 600, lineHeight: 1.3 }}>{e.title}</div>
          {e.detail && <div className="dim" style={{ fontSize: 14, lineHeight: 1.4, overflowWrap: "anywhere" }}>{e.detail}</div>}
        </div>
        {when && <span className="dim" style={{ flexShrink: 0, fontSize: 13.5, paddingTop: 2, whiteSpace: "nowrap" }}>{when}</span>}
      </div>
    );
  };

  return (
    <>
      {upcoming.length > 0 && (
        <div className="section">
          <div className="seclabel"><Icon name="schedule" size={13} /> {t("jobs.timelineUpcoming")}</div>
          {upcoming.map((e, i) => row(e, i, true))}
        </div>
      )}
      {timelineDays(past).map((day) => (
        <div className="section" key={day.key}>
          <div className="seclabel">{day.label}</div>
          {day.events.map((e, i) => row(e, i, false))}
        </div>
      ))}
    </>
  );
}
