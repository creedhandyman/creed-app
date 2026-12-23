"use client";
/**
 * Drive-time hints on Schedule (rules: lib/drive-days, lookups: lib/geo-locate):
 *  - DaySuggestions: in the booking sheet, the days that group this job with
 *    nearby booked work, and what the chosen day adds in driving;
 *  - useWeekDrive: the Week view's driving per day, plus waiting jobs that sit
 *    close to a day that's already booked.
 * Every time shown is an estimate and says so. No location = no number: the
 * sheet falls back to a street-name match, the week row just leaves it out.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { Icon } from "./Icon";
import { collectWeek, type Crew } from "@/lib/dispatch-week";
import { addDaysYmd, entryJob, fmtClock, isJobScheduled, localYmd, readyToBook, stopsForDay } from "@/lib/day-plan";
import { hhmmToMin, type LatLng, type PlanOptions } from "@/lib/route-plan";
import { addrKey, locateAll, type Located } from "@/lib/geo-locate";
import { dayDrive, dayTrier, daysToTry, LOOKAHEAD_DAYS, plausible, sameStreetVisit, suggestDays, targetFor, type DayDrive, type DayFit } from "@/lib/drive-days";
import { workDaysFor } from "@/lib/work-days";
import type { Job, Profile, ScheduleEntry } from "@/lib/types";

/** Waiting jobs looked at for the Week view (oldest first). */
const MAX_WAITING = 20;

const dayLabel = (ymd: string) => new Date(ymd + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const daysApart = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);
const fill = (key: string, v: Record<string, string | number>) =>
  Object.entries(v).reduce((s, [k, x]) => s.replace(`{${k}}`, () => String(x)), t(key));

/** The 15s refresh hands back new lists with the same rows in them. Keep the old
 *  list then, so the planning below only reruns when something changed. */
function useSteady<T>(rows: T[], sig: (row: T) => unknown): T[] {
  const kept = useRef<{ rows: T[]; key: string }>({ rows, key: "" });
  return useMemo(() => {
    const key = JSON.stringify(rows.map(sig));
    if (key !== kept.current.key) kept.current = { rows, key };
    return kept.current.rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
}

/** What the planning reads. */
function useBoard() {
  const all = (row: unknown) => row;
  return {
    jobs: useSteady(useStore((s) => s.jobs), (j) => [j.id, j.property, j.status, j.total_hrs, j.requested_tech, j.archived, j.created_at, String(j.rooms || "").length]),
    schedule: useSteady(useStore((s) => s.schedule), all),
    timeEntries: useSteady(useStore((s) => s.timeEntries), (e) => [e.id, e.job, e.job_id, e.start_time, e.end_time, e.hours]),
    timeOff: useSteady(useStore((s) => s.timeOffRequests), all),
    profiles: useSteady(useStore((s) => s.profiles), (p) => [p.id, p.name, p.role]),
  };
}

/** Who's working and the hours, as set on the Dispatch tab. */
function usePlanning(profiles: Profile[]): { crew: Crew[]; opts: Partial<PlanOptions>; dayMin: number } {
  return useMemo(() => {
    let saved: { crewOff?: string[]; start?: string; end?: string } = {};
    try { saved = JSON.parse(localStorage.getItem("c_disp_opts") || "{}") || {}; } catch { /* defaults */ }
    const all = profiles.map((p) => ({ id: p.id, name: p.name }));
    const on = all.filter((p) => !saved.crewOff?.includes(p.id));
    const dayStartMin = hhmmToMin(saved.start) ?? 480;
    const dayEndMin = hhmmToMin(saved.end) ?? 1020;
    return { crew: on.length ? on : all, opts: { dayStartMin, dayEndMin }, dayMin: Math.max(60, dayEndMin - dayStartMin) };
  }, [profiles]);
}

/** Today's work can't start before now (next quarter hour, plus a few minutes). */
function todayStart(today: string): Record<string, number> {
  const now = new Date();
  return { [today]: Math.ceil((now.getHours() * 60 + now.getMinutes() + 15) / 15) * 15 };
}

/** Where these addresses are. `left` = still being looked up (null = done). */
function useLocations(addrs: string[], on: boolean): { at: (a: string) => LatLng | null | undefined; left: number | null; failed: boolean } {
  const orgAddress = useStore((s) => s.org?.address);
  const [got, setGot] = useState<Located & { key: string }>({ points: new Map(), failed: false, key: "" });
  const [asking, setAsking] = useState(0);
  const list = [...new Set(addrs.map((a) => a.trim()).filter(Boolean))];
  const key = on ? list.join("\n") : "";
  useEffect(() => {
    if (!key) return;
    let alive = true;
    setAsking(0);
    void locateAll(key.split("\n"), orgAddress, () => alive, (_soFar, n) => { if (alive) setAsking(n); })
      .then((r) => { if (alive) setGot({ ...r, key }); });
    return () => { alive = false; };
  }, [key, orgAddress]);
  const at = useMemo(() => (a: string) => got.points.get(addrKey(a)), [got]);
  // Until this exact list is answered, it's still looking: never "not on the map".
  return { at, left: key && got.key !== key ? asking : null, failed: got.failed };
}

export interface PickedDay { day: string; end: string | null; time: string; crew: string[] }

const hint: React.CSSProperties = { fontSize: 12.5, marginTop: 8, lineHeight: 1.45 };
const purple = (on: boolean): React.CSSProperties => ({
  width: "100%", display: "flex", alignItems: "flex-start", gap: 8, textAlign: "left", cursor: "pointer",
  background: on ? "rgba(157,78,221,.24)" : "rgba(157,78,221,.1)", border: `1px solid rgba(157,78,221,${on ? ".8" : ".35"})`,
  borderRadius: 10, padding: "9px 11px", marginTop: 6, fontSize: 13, color: "inherit",
});

export function DaySuggestions({ address, jobId, edit, day, end, workers, promised, onPick }: {
  address: string;
  jobId: string | null;
  /** The visit being moved, if it's not a new one. */
  edit: ScheduleEntry | null;
  day: string;
  end: string | null;
  workers: string[];
  /** "HH:MM" the person typed (a time that's only a default isn't a promise). */
  promised: string;
  onPick: (p: PickedDay) => void;
}) {
  const { jobs, schedule, timeEntries, timeOff, profiles } = useBoard();
  const org = useStore((s) => s.org);
  const plan = usePlanning(profiles);
  const today = localYmd();
  const workDays = workDaysFor(org);

  const picked = useMemo(
    () => profiles.filter((p) => workers.includes(p.name)).map((p) => ({ id: p.id, name: p.name })),
    [profiles, workers],
  );
  const crew = picked.length ? picked : plan.crew;
  // The chosen day may be past the two weeks: look at its days too.
  const days = useMemo(() => {
    const out = Array.from({ length: LOOKAHEAD_DAYS }, (_, i) => addDaysYmd(today, i));
    const last = end && end > day ? end : day;
    for (let d = day, n = 0; d && d <= last && n < 60; d = addDaysYmd(d, 1), n++) if (d >= today && !out.includes(d)) out.push(d);
    return out.sort();
  }, [today, day, end]);

  const job = (jobId ? jobs.find((j) => j.id === jobId) : undefined) ?? entryJob({ job: address, job_id: jobId }, jobs);
  const spanned = end && end > day
    ? Array.from({ length: 60 }, (_, i) => addDaysYmd(day, i)).filter((d) => d <= end && workDays.includes(new Date(d + "T12:00:00").getDay()))
    : [];
  const wantDays = end && end > day ? Math.max(1, spanned.length) : edit ? 1 : undefined;
  // Saturday to Monday is saved as Monday (work-days.ts): check that day.
  const startDay = spanned[0] ?? day;
  const { target, booked } = useMemo(() => ({
    target: targetFor({ address, job, edit, schedule, jobs, crew, picked: picked.length, fixedMin: hhmmToMin(promised) ?? undefined, wantDays }),
    // A job of several days can run past the window; its later days count too.
    booked: collectWeek({ jobs, schedule: schedule.filter((e) => e.id !== edit?.id), timeEntries, crew, days: [...days, ...Array.from({ length: 30 }, (_, i) => addDaysYmd(days[days.length - 1], i + 1))], includeQuoted: false, dayMin: plan.dayMin }).booked,
  }), [address, job, edit, schedule, jobs, timeEntries, crew, picked.length, promised, wantDays, days, plan.dayMin]);

  const baseAddr = (org?.address || "").trim();
  const inView = new Set(days);
  const loc = useLocations([address, baseAddr, ...booked.filter((b) => !b.external && inView.has(b.day)).map((b) => b.entry.job)], true);
  const base = (baseAddr && loc.at(baseAddr)) || null;
  const pt = plausible(loc.at(address), base);

  const found = useMemo(() => {
    if (!pt) return null;
    const tryDay = dayTrier({ target, pt, booked, coords: loc.at, base, crew, timeOff, startMinByDay: todayStart(today), opts: plan.opts, workDays, partOfTeam: picked.length > 0 && plan.crew.length > picked.length });
    const window = days.filter((d) => d < addDaysYmd(today, LOOKAHEAD_DAYS));
    return {
      ideas: suggestDays(tryDay, daysToTry(today, booked, window.length, workDays), target.days > 1),
      chosen: day >= today ? tryDay(startDay) : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, booked, pt?.lat, pt?.lng, base?.lat, base?.lng, loc.at, crew, timeOff, today, plan.opts, day, startDay, days]);

  const nameOf = (ids: string[]) => crew.filter((c) => ids.includes(c.id)).map((c) => c.name.split(" ")[0]).join(" + ");
  const showWho = !picked.length && crew.length > 1;
  const pick = (f: DayFit) => onPick({
    day: f.day, end: f.end ?? null, time: f.time,
    crew: showWho ? crew.filter((c) => f.techIds.includes(c.id)).map((c) => c.name) : [],
  });
  const heading = (
    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 12, fontSize: 12.5, fontWeight: 600 }}>
      <Icon name="navigation" size={13} color="#b98aff" /> {t("drive.title")}
    </div>
  );

  if (loc.left !== null) {
    return <div role="status">{heading}<div className="dim" style={hint}>{loc.left ? fill("drive.locating", { n: loc.left }) : t("drive.checking")}</div></div>;
  }

  // Not on the map (or no way to ask): street name only, and no times.
  if (!found) {
    const street = sameStreetVisit(address, schedule, today, edit?.id);
    return (
      <div>
        {heading}
        <div className="dim" style={hint}>{t(loc.failed ? "drive.noMap" : "drive.noAddress")}</div>
        {street && street.day !== day && (
          <button type="button" onClick={() => onPick({ day: street.day, end: end && end > day ? addDaysYmd(street.day, daysApart(day, end)) : null, time: "", crew: [] })} style={purple(false)}>
            <span><b>{dayLabel(street.day)}</b><br /><span className="dim">{fill("drive.sameStreet", { address: street.address })}</span></span>
          </button>
        )}
      </div>
    );
  }

  const { ideas, chosen } = found;
  const busy = booked.some((b) => b.day >= day && b.day <= (chosen?.end ?? day));
  const nobodyKnows = booked.some((b) => !b.external && inView.has(b.day) && !plausible(loc.at(b.entry.job), base));
  return (
    <div>
      {heading}
      {ideas.map((f) => {
        const on = f.day === day && (f.end ?? null) === (end && end > day ? end : null);
        return (
          <button key={f.day} type="button" aria-pressed={on} onClick={() => pick(f)} style={purple(on)}>
            <Icon name={on ? "check" : "sparkle"} size={14} color="#b98aff" style={{ marginTop: 2, flexShrink: 0 }} />
            <span style={{ minWidth: 0 }}>
              <b>{f.end ? `${dayLabel(f.day)} – ${dayLabel(f.end)}` : dayLabel(f.day)}{!promised && f.time ? ` · ${fill("drive.around", { time: fmtClock(f.time) })}` : ""}</b>
              {showWho && f.techIds.length > 0 && <span> · {nameOf(f.techIds)}</span>}
              <span className="dim" style={{ display: "block", fontSize: 12.5, marginTop: 1 }}>
                {f.end ? fill("drive.openStretch", { n: target.days }) : fill("drive.adds", { n: f.addMin })}
                {f.near && f.near.min <= 30 ? ` · ${f.near.min ? fill("drive.away", { address: f.near.address, n: f.near.min }) : t("drive.samePlace")}` : ""}
              </span>
            </span>
          </button>
        );
      })}
      {ideas.length === 0 && (
        <div className="dim" style={hint}>{target.days > 1 ? fill("drive.noStretch", { n: target.days }) : t("drive.nothingNear")}</div>
      )}
      {chosen && !ideas.some((f) => f.day === day) && (
        <div style={hint}>
          <b>{dayLabel(day)}:</b>{" "}
          {chosen.own ? t("drive.alreadyOn") : chosen.fits
            ? <>{fill("drive.adds", { n: chosen.addMin })}{chosen.near ? ` · ${chosen.near.min ? fill("drive.closest", { address: chosen.near.address, n: chosen.near.min }) : t("drive.samePlace")}` : busy ? "" : ` · ${t("drive.onlyStop")}`}</>
            : <span style={{ color: "var(--color-warning)" }}>{t(promised ? "drive.noRoomAtTime" : "drive.noRoom")}</span>}
        </div>
      )}
      <div className="dim" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.4 }}>
        {t("drive.estimate")}
        {target.guessed ? ` ${t("drive.guessedHours")}` : ""}
        {!base ? ` ${t("drive.noShop")}` : ""}
        {loc.failed || nobodyKnows ? ` ${t("drive.someMissing")}` : ""}
      </div>
    </div>
  );
}

// ── Week view ────────────────────────────────────────────────────────

export interface WaitingFit { job: Job; fit: DayFit; crew: string[] }
export interface WeekDrive {
  drives: Map<string, DayDrive>;
  /** Waiting jobs near a booked day, on the one day that suits each best. */
  waiting: Map<string, WaitingFit[]>;
  left: number | null;
  failed: boolean;
}

export function useWeekDrive({ days, person, on, canBook }: {
  days: string[];
  /** The Schedule's worker filter (null = everyone). */
  person: string | null;
  on: boolean;
  /** Offer waiting jobs (owners / managers). */
  canBook: boolean;
}): WeekDrive {
  const { jobs, schedule, timeEntries, timeOff, profiles } = useBoard();
  const org = useStore((s) => s.org);
  const plan = usePlanning(profiles);
  const today = localYmd();
  const key = days.join();

  const work = useMemo(() => {
    if (!on) return { stops: [], todo: [], crew: [], booked: [] };
    const stops = days.map((day) => ({ day, list: stopsForDay({ schedule, jobs, timeEntries, day }).filter((s) => !person || s.crew.includes(person)) }));
    const me = person ? profiles.filter((p) => p.name === person).map((p) => ({ id: p.id, name: p.name })) : [];
    const crew: Crew[] = me.length ? me : plan.crew;
    const ahead = days.filter((d) => d >= today);
    const booked = canBook ? collectWeek({ jobs, schedule, timeEntries, crew, days: ahead, includeQuoted: false, dayMin: plan.dayMin }).booked : [];
    const todo = booked.length
      ? jobs.filter((j) => !j.archived && !!j.property?.trim() && readyToBook(j.status) && !isJobScheduled(j, schedule))
        .sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "")).slice(0, MAX_WAITING)
      : [];
    return { stops, todo, crew, booked };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, key, person, canBook, jobs, schedule, timeEntries, profiles, plan, today]);

  const baseAddr = (org?.address || "").trim();
  const loc = useLocations([baseAddr, ...work.stops.flatMap((d) => d.list.map((s) => s.entry.job)), ...work.todo.map((j) => j.property)], on);

  return useMemo(() => {
    const drives = new Map<string, DayDrive>();
    const waiting = new Map<string, WaitingFit[]>();
    if (!on || loc.left !== null) return { drives, waiting, left: loc.left, failed: loc.failed };
    const base = (baseAddr && loc.at(baseAddr)) || null;
    for (const { day, list } of work.stops) {
      const d = dayDrive({ stops: list.map((s) => ({ address: s.entry.job, time: s.time, crew: s.crew })), coords: loc.at, base });
      if (d) drives.set(day, d);
    }
    const start = todayStart(today);
    const busyDays = [...new Set(work.booked.map((b) => b.day))].sort();
    for (const job of work.todo) {
      const pt = plausible(loc.at(job.property), base);
      const target = targetFor({ address: job.property, job, schedule, jobs, crew: work.crew, picked: 0 });
      if (!pt || target.days > 1) continue;
      const tryDay = dayTrier({ target, pt, booked: work.booked, coords: loc.at, base, crew: work.crew, timeOff, startMinByDay: start, opts: plan.opts, workDays: workDaysFor(org), partOfTeam: work.crew.length < plan.crew.length });
      const [fit] = suggestDays(tryDay, busyDays, false, 1);
      if (fit) waiting.set(fit.day, [...(waiting.get(fit.day) || []), { job, fit, crew: work.crew.filter((c) => fit.techIds.includes(c.id)).map((c) => c.name) }]);
    }
    return { drives, waiting, left: null, failed: loc.failed };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, work, loc.at, loc.left, loc.failed, baseAddr, today, timeOff, plan]);
}

/** One day row's extra lines: driving, then waiting jobs close by. */
export function WeekDayDrive({ day, info, onBook }: { day: string; info: WeekDrive; onBook: (w: WaitingFit) => void }) {
  const d = info.drives.get(day);
  const near = info.waiting.get(day) || [];
  if (!d && !near.length) return null;
  return (
    <div style={{ marginTop: 6 }}>
      {d && (
        <div className="dim" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 5 }}>
          <Icon name="navigation" size={11} color="var(--color-dim)" />
          <span>
            {fill(d.trips > 1 ? "drive.dayTrips" : "drive.day", { n: d.min, trips: d.trips })}
            {d.missing ? ` · ${fill("drive.dayMissing", { n: d.missing })}` : ""}
          </span>
        </div>
      )}
      {near.slice(0, 2).map((w) => (
        <button key={w.job.id} type="button" onClick={(e) => { e.stopPropagation(); onBook(w); }} style={{ ...purple(false), alignItems: "center", padding: "8px 10px" }}>
          <Icon name="sparkle" size={13} color="#b98aff" style={{ flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0 }}>
            <b style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{w.job.property}</b>
            <span className="dim" style={{ fontSize: 12 }}>{t("drive.waiting")} · {fill("drive.adds", { n: w.fit.addMin })}</span>
          </span>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "#b98aff", flexShrink: 0 }}>{t("sched.assign")}</span>
        </button>
      ))}
    </div>
  );
}
