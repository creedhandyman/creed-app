"use client";
/**
 * Put an accepted week plan on the calendar: the ONE write path for the
 * Dispatch screen's "Apply plan" and for Ask Grizz's "plan the week".
 *
 * New jobs get a schedule row (job → scheduled, like Schedule's quick-add);
 * booked visits get the time / tech / day the plan picked. Crew alerts for the
 * whole plan go out as ONE batch (3+ per person collapse into a single "your
 * schedule was updated"). Callers confirm first and reload afterwards.
 */
import { db } from "./supabase";
import { useStore } from "./store";
import { noticesFor, sendScheduleNotices } from "./schedule-notify-client";
import type { Notice } from "./schedule-notify";
import type { SchedulePatch, SchedulePost } from "./dispatch-week";

export async function applyPlanWrites({ posts, patches }: { posts: SchedulePost[]; patches: SchedulePatch[] }): Promise<{ done: number; failed: number }> {
  let done = 0, failed = 0;
  const notices: Notice[] = [];
  const jobs = useStore.getState().jobs;
  for (const p of posts) {
    const row: Record<string, unknown> = { sched_date: p.sched_date, job: p.job, job_id: p.jobId, note: p.note };
    // Only send end_date for a real range (works before that column's migration).
    if (p.end_date) row.end_date = p.end_date;
    if (await db.post("schedule", row) === null) { failed++; continue; }
    done++;
    notices.push(...noticesFor(null, row as { sched_date: string }));
    const j = jobs.find((x) => x.id === p.jobId);
    if (j && (j.status === "accepted" || j.status === "quoted")) await db.patch("jobs", j.id, { status: "scheduled" });
  }
  for (const p of patches) {
    if (await db.patch("schedule", p.entryId, p.patch)) {
      done++;
      const before = useStore.getState().schedule.find((e) => e.id === p.entryId);
      if (before) notices.push(...noticesFor(before, { ...before, ...p.patch } as typeof before));
    } else failed++;
  }
  sendScheduleNotices(notices);
  return { done, failed };
}
