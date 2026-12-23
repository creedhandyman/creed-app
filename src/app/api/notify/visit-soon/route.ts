import { NextRequest, NextResponse } from "next/server";
import { serviceClient } from "@/lib/api-auth";
import { cronAuth } from "@/lib/cron-auth";
import { readAll } from "@/lib/big-reads";
import { localNow, readBookingSettings } from "@/lib/booking";
import { dispatchNotifications, resolveRecipients } from "@/lib/notify-server";
import { jobIsOver, leadMinutes, reminderKey, reminderText, visitCrew, visitsStartingSoon, type SoonRow } from "@/lib/visit-soon";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Every 10 minutes (vercel.json): tell the crew a visit starts in about 30
 * minutes (bell + push; a text too when crew texting is on). Rules in
 * lib/visit-soon.ts. `?dry=1` lists what would be sent and sends nothing.
 *
 * Each person gets one reminder per visit start: before sending, the reminders
 * already written in the last few hours are read back and matched by
 * person + wording (the start time is in the title).
 */
type Row = SoonRow & { org_id: string };
type JobRow = { id: string; client?: string | null; customer_id?: string | null; property?: string | null; status?: string | null; archived?: boolean | null; requested_tech?: string | null };

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function handle(req: NextRequest) {
  if (!cronAuth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  const sb = serviceClient();
  const now = Date.now();

  // Any time zone's "today" is within a day of UTC's; multi-day visits may
  // have started up to a month back.
  const { data, error } = await readAll<Row>((a, b) => sb.from("schedule")
    .select("id, org_id, sched_date, end_date, job, job_id, note, start_time, booking_status")
    .gte("sched_date", ymd(now - 31 * 86_400_000)).lte("sched_date", ymd(now + 86_400_000)).order("id").range(a, b));
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  const byOrg = new Map<string, Row[]>();
  for (const r of data) {
    if (!r.org_id) continue;
    if (!byOrg.has(r.org_id)) byOrg.set(r.org_id, []);
    byOrg.get(r.org_id)!.push(r);
  }
  if (!byOrg.size) return NextResponse.json({ ok: true, sent: 0 });

  // crew_remind_min is the business's choice (0 = off). Before its migration
  // (20261204_crew_reminders.sql) has run the column is missing: read without
  // it and everyone gets the default 30 minutes.
  type OrgRow = { id: string; booking_tz?: string | null; crew_remind_min?: number | null };
  const orgIds = [...byOrg.keys()];
  let orgs: OrgRow[] = [];
  const withLead = await sb.from("organizations").select("id, booking_tz, crew_remind_min").in("id", orgIds);
  if (withLead.error) {
    const plain = await sb.from("organizations").select("id, booking_tz").in("id", orgIds);
    orgs = (plain.data || []) as OrgRow[];
  } else orgs = (withLead.data || []) as OrgRow[];
  const tzOf = new Map(orgs.map((o) => [o.id, readBookingSettings(o as Record<string, unknown>).tz]));
  const leadOf = new Map(orgs.map((o) => [o.id, leadMinutes(o.crew_remind_min)]));

  let sent = 0;
  const preview: { org: string; title: string; body: string; to: number }[] = [];
  for (const [orgId, rows] of byOrg) {
    try {
      const soon = visitsStartingSoon(rows, localNow(new Date(now), tzOf.get(orgId) || readBookingSettings(null).tz), leadOf.get(orgId) ?? leadMinutes(null));
      if (!soon.length) continue;

      const jobIds = [...new Set(soon.map((v) => v.row.job_id).filter(Boolean))] as string[];
      const jobs = new Map<string, JobRow>();
      if (jobIds.length) {
        const { data: js } = await sb.from("jobs").select("id, client, customer_id, property, status, archived, requested_tech").eq("org_id", orgId).in("id", jobIds);
        for (const j of (js || []) as JobRow[]) jobs.set(j.id, j);
      }
      // A job with no name typed on it shows its linked customer's name.
      const custIds = [...new Set([...jobs.values()].filter((j) => !String(j.client || "").trim() && j.customer_id).map((j) => j.customer_id as string))];
      const custName = new Map<string, string>();
      if (custIds.length) {
        const { data: cs } = await sb.from("customers").select("id, name").eq("org_id", orgId).in("id", custIds);
        for (const c of (cs || []) as { id: string; name?: string | null }[]) custName.set(c.id, c.name || "");
      }

      // Already told (this run's retries and the runs before it).
      const { data: old } = await sb.from("notifications").select("user_id, title, body")
        .eq("org_id", orgId).eq("type", "visit_reminder").gte("created_at", new Date(now - 3 * 3_600_000).toISOString()).limit(1000);
      const told = new Set(((old || []) as { user_id: string; title: string; body: string }[]).map((n) => reminderKey(n.user_id, n)));

      // Already there: an open shift on that job. time_entries.start_time is
      // TEXT ("09:15 AM"), so comparing it to an ISO timestamp matched nothing
      // and clocked-in crew were still pinged (2.0 sweep). Open = no end_time.
      const { data: open } = await sb.from("time_entries").select("user_id, job_id, end_time")
        .eq("org_id", orgId).or("end_time.is.null,end_time.eq.").limit(1000);
      const onJob = new Set(((open || []) as { user_id?: string | null; job_id?: string | null; end_time?: string | null }[])
        .filter((e) => !e.end_time && e.user_id && e.job_id).map((e) => `${e.user_id}|${e.job_id}`));

      for (const v of soon) {
        const job = v.row.job_id ? jobs.get(v.row.job_id) || null : null;
        if (jobIsOver(job)) continue;
        const crew = visitCrew(v.row, job?.requested_tech);
        const people = await resolveRecipients(sb, orgId, crew.length ? { names: crew, event: "assigned" } : { managers: true, event: "assigned" });
        const text = reminderText(v, {
          address: job?.property || v.row.job,
          customer: String(job?.client || "").trim() || (job?.customer_id ? custName.get(job.customer_id) : ""),
        });
        const to = people.filter((p) => !told.has(reminderKey(p.id, text)) && !(job && onJob.has(`${p.id}|${job.id}`)));
        if (!to.length) continue;
        preview.push({ org: orgId, title: text.title, body: text.body, to: to.length });
        if (dry) continue;
        const r = await dispatchNotifications(sb, {
          orgId, type: "visit_reminder", title: text.title, body: text.body,
          jobId: job?.id || null, smsBody: `${text.title}: ${text.body}`, recipients: to,
        });
        sent += r.created;
        for (const p of to) told.add(reminderKey(p.id, text));
      }
    } catch (e) {
      // One business's trouble must not stop the others' reminders.
      // eslint-disable-next-line no-console
      console.error("[visit-soon]", orgId, e instanceof Error ? e.message : e);
    }
  }
  return NextResponse.json(dry ? { ok: true, dry: true, would_send: preview.map(({ title, to }) => ({ title, to })) } : { ok: true, sent });
}

export const GET = handle;
export const POST = handle;
