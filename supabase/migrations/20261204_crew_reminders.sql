-- supabase/migrations/20261204_crew_reminders.sql
-- How long before a timed visit its crew are reminded ("Job starts at 9:00
-- AM", cron /api/notify/visit-soon). Operations -> Settings -> Crew reminders.
-- Safe to re-run.
--
-- organizations.crew_remind_min   minutes before the start; 0 = off;
--                                 NULL = the default, 30
--
-- No policy change: the column follows the organizations table's existing RLS.

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS crew_remind_min INTEGER;
