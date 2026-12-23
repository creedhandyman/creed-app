# Domain rules: one home per rule

Moved out of CLAUDE.md to keep it short. Same text, same rules: read it before working in this area.
These were bullets under "Conventions in the codebase"; the last one came from the open follow-ups list.

## Conventions in the codebase (domain rules)

- **Time tracking**: clock-in inserts a `time_entries` row with
  `start_time` set, `end_time` empty, `hours: 0`. Clock-out patches
  that same row. The active row's id lives in localStorage as
  `c_t_active_id`. Both Timer.tsx and WorkVision.tsx share this state.
  **Server check (2026-10-13)**: that local state is reconciled with the
  server — after each online load `store.reconcileClock` asks "is my active
  row still open?" (by-id read, signed-in session only; skipped while a
  close-write for it is queued) and, if it was closed/removed elsewhere (a
  manager's Force clock-out, another phone), clears the local clock and sets
  `clockReset {id}`, which Timer/WorkVision/Home follow. Every shift close
  (clock-out, force-out, Set finish time, ghost delete) goes through the
  offline queue with `onlyIfOpen` (lands only while `end_time IS NULL`; a
  conflict keeps the server's times + toasts); clock-ins replay insert-only
  (`ignoreDuplicates`). Rule when a close finds the row already closed:
  `lib/clock-sync.ts resolveClose` (tested) — our own retry = done; paid rows
  never written; the tech's OWN clock-out (`earlierWins`) replaces a LATER
  office close on an unpaid row, office closes never shrink a real one.
  Clock-out flips local state off immediately (the write is queued
  synchronously) and `markLocalClockOut` keeps reconcile from reading our own
  close as the office's. The 15s poll retries the queue; transient errors
  (no code, PGRST000-003/303, 57014, 08xxx…) retry for 24h from the first
  failure. Never add an unconditional end_time patch — pass `onlyIfOpen`.
- **Quote pricing**: the min-labor-floor → trip-fee → discount → tax →
  grand-total cascade lives in ONE place — `src/lib/pricing.ts`
  `priceCascade()` — consumed by QuoteForge's live preview (headline +
  each Good/Better/Best tier) AND export-pdf (headline + tier columns).
  LINE mode (pass `subtotalRaw`) = QuoteForge's per-line-rounded math;
  AGGREGATE mode (omit it) = export-pdf's cent-rounded labor. Never
  re-implement the cascade inline — a regression suite covers it (the
  zzz quote-math audit test in the worktree, AUDIT_RUN=1 gated).
  **Its inputs too (2026-10-28)**: the org-settings side — labor rate (per-quote
  override → org → $55), trade rates, min hours (override → org → 1; 0 is
  honored), trip fee, tax %, tax mode, markup — resolves in `pricing.ts
  pricingInputs(org, overrides)`. QuoteForge, quote-pdf and the lead draft call
  it; never re-derive "min hours defaults to 1" / "trip fee || 0" at a call
  site (`pricing-inputs.test.ts`). The ZIP materials tax stays separate
  (`material-tax.ts`).
  **Saved quotes keep their rates (2026-11-14)**: saves write `pricedRates`
  (default + trade rates) on the blob; readers pass `readPricedRates(blob,
  legacy)` (quote-blob.ts) as `pricingInputs(org, {priced})` — older quotes
  infer the rate from their saved labor. Never price a SAVED quote from the
  org's current rates (QuoteForge load, quote-pdf, /status all do this).
- **Money rollups**: revenue / net-profit math lives in ONE place —
  `src/lib/financials.ts` `profitSnapshot()` — consumed by the Financials
  screen AND the Ops hub KPIs (dashboard Revenue·mo mirrors its revenue
  rule). Rules: parseEntryDate (LOCAL) date filtering, job_date||created_at
  anchor, archived excluded, revenue = complete/invoiced/paid, labor = only
  entries on completed jobs at `amount || hrs×current rate`, materials =
  receipts else charged. Financials' "Month" pill = CALENDAR month-to-date
  (not rolling 30d) so hub → Financials shows the same number. Never
  re-implement a profit figure inline — extend the snapshot.
- **Reads that grow** (whole tables, long id lists): `lib/big-reads.ts`
  `readAll` / `readByIds`. Never `.limit()` over 1,000 (Supabase stops there
  silently) and never a bare `.in()` on a list that can pass a few hundred ids.
- **One home per rule (deepening pass, 2026-10-28)** — call these, never
  re-inline them (each has a test in `src/__tests__`):
  - `lib/clock.ts` — OWNS the c_t_* clock keys (`readLocalClock` /
    `writeLocalClock` / `clearLocalClock`) and the whole `clockIn` /
    `clockOut({reason:'self'|'force'})` sequence (stable row id, GPS stamps,
    scheduled→active, onlyIfOpen/earlierWins, markLocalClockOut). Timer +
    WorkVision call it; screens only show dialogs. Owner rules: a clock-out
    that can't find its open row NEVER posts a second entry; one brief-shift
    cutoff (rounded hrs ≥ 0.01).
  - `lib/pay.ts` — `entryAmount` / `unpaidFor` / `isUsersEntry` / `roundHours`.
    **No `rate || 55` for pay** (owner, 2026-10-28): rate ≤ 0 earns $0 and
    shows "No rate"; Payroll's per-person Process Pay refuses like Process
    All. (`org.default_rate || 55` for the CUSTOMER labor rate in quotes is a
    different thing and stays.)
  - `lib/payroll-runner.ts` `settleStuckPay`: a pay run whose record "didn't
    save" is settled here only. Look for the record first (the answer may just
    have been lost), un-pay only this run's hours (its own `paid_at`), and say
    so on screen when neither works (`RunPayrollResult.stuck`).
  - `lib/job-entries.ts` `entriesForJob` / `receiptsForJob` — job_id, else
    address match credited only to the OLDEST job there (learning uses it too).
  - `lib/job-transition.ts` `transitionJob` (status patch + learning +
    equipment stamp) and `shouldPromptReview` (honors the org opt-out).
  - `lib/job-blob.ts` `readBlob(rooms)` / `jobBlob(row)` / `woKey` — the only
    way to READ `jobs.rooms` (never throws, {} on bad data).
  - `lib/quote-blob.ts` `readQuoteSettings(blob)` (+ `readDiscount`,
    `readLaborRate`, `readMinLaborHours`, `readTaxMode`, `readMaterialTax`,
    `readTierNames`, `readCrewSize`, `readEstDays`) — the ONE validity rule for a
    quote's per-quote settings read back from the blob (discount needs a positive
    value; min hours 0 is valid; tax mode is one of 3; names default to
    Better/Best…). Used by the QuoteForge load, quote-pdf, the Jobs invoice and
    /status — never re-check these inline. Photos are NOT in it on purpose (the
    PDF keeps `rendered`, the editor clamps types).
  - `lib/quote-blob.ts readTierRooms(blob)` — the quote lines WITH their option
    tags: on a tiered quote an untagged line takes its tiers from its work-order
    task (itemId, else trade + detail); untagged everywhere = in all options.
    Every reader that prices or shows options uses it (PDF, /status, approve
    route, editor load, job summary); tierSplit is never required. The approval
    fingerprint stays on the SAVED lines (job 71b12f98 fix, 2026-11-17).
  - `lib/quote-save.ts` `buildQuoteSave(input)` → `{row, blob, droppedDone}` —
    what QuoteForge's `saveJob` WRITES, pure (2026-10-29): work-order merge
    (editable fields from the new step; only `done`/`completed_at` inherited from
    the prior task, matched by line id then room|detail key, each prior used
    once; option-membership tags; a quote with lines never saves an empty work
    order), photo merge (keep all, append new urls), prior blob spread first so
    keys QuoteForge doesn't own survive (jobNotes, approval, leadDraft) while the
    ones it owns are written explicitly (clearing really clears), status rule
    (new → quoted; edit keeps status; lead → quoted), accepted-option lock
    (re-save stays on the accepted option + prunes the work order; pre-approval =
    headline option, never `gt`), `job_date` only when creating. Also
    `dominantTrade(rooms)`. `saveJob` just validates, calls it, writes, resets the
    screen. Tested in `quote-save.test.ts`. Pricing numbers are INPUTS (the
    cascade stays in pricing.ts). The old per-task console.log of edited fields
    was dropped; the dropped-done warning is kept.
  - `lib/job-write.ts` (pure core) + `lib/job-write-client.ts` (Supabase +
    store wiring) — the way to WRITE it from the app (2026-10-29):
    `patchBlob(jobId, {key: value} | blob => delta | SKIP)`. Instant on-screen
    update, ONE per-job queue shared by Jobs / Work mode / offline photo replay,
    every write merged onto the SERVER's current blob (never the stale store
    copy — that clobbered the `approval` record once), nothing written when
    nothing changes, never throws (`{ok:false, reason}`). A function change runs
    twice (store copy, then server blob) so keep it pure; return only the keys
    you touched. `addPhoto(photo)` = append deduped by url; `runSerialized(jobId,
    task)` / `settled(jobId)` for anything else that must not interleave (the
    wo-queue flush). **One shared queue (2026-11-21)**: `lib/job-serial.ts
    jobSerial` is the per-job queue for patchBlob AND wo-queue's flush (which
    queues each job's read-merge-write itself — never wrap `flushWoQueue` in
    `runSerialized`, it would wait on itself); flushes chain app-wide. loadAll
    keeps the screen's `rooms` for any job written since its reads went out
    (`blobWrittenSince`), and synced ticks stay as a guard for 2 min
    (`wo-queue tapsForRead`). Fixed "checked boxes flip back" (the 15s poll's
    flush raced the tap's flush; a poll read sent before a write landed
    replaced the screen copy). Tests `wo-tick-stale-poll.test.ts`.
    A failed write leaves the optimistic value until the 15s
    poll reconciles (as before). NOT moved onto it: wo-queue's offline ticks,
    QuoteForge's whole-blob saves, and the server routes (approve /
    record-approval / lead-draft keep their own status-guarded writes).
    Tested at the interface with fake adapters (`job-write.test.ts`).
  - `lib/job-photo-upload.ts uploadJobPhoto(jobId, file, tag)` — every job
    photo (Work mode + the Jobs tab's `JobPhotos` section) with the shared
    `PhotoTypePicker` (Before / Work / After) and `lib/photo-tag.ts
    defaultPhotoTag`. `day-plan afterVisitRemoved` — what the store drops /
    the job's status goes back to when a visit is deleted (applied at once).
  - `lib/sms-consent.ts autoTextConsent` (+ `sms-recipient.ts
    recipientConsent` for residents) — every AUTOMATIC Twilio text to a
    customer asks it first (2026-11-12, see shipped-systems.md "Text consent
    per customer"). Hand-sent texts (Messages app) never do.
  - `lib/trade-classify.ts pickTrade` — the trade bucket of every quote line
    (owner's pick → overrides → keep bucket unless clearly wrong → scorer);
    damage words like "water damage" never mean Plumbing alone (2026-11-17).
  - `lib/quote-review.ts` — the deterministic nets under the AI quote prompt
    (2026-12-15, Emporia review): one supplies line per kind, Compliance-type
    pseudo-rooms covered by Whole Property lines, travel 0.5h per day on
    site, a $0 asbestos/lead testing note, and owner notes for double dump
    fees, paint/primer quantities, repaint lines with no paint, water damage
    quoted as caulk and P/D findings no line names. Log each reviewed quote's
    misses in /mnt/project-files/creed-quotes/quote-review-log.md.
  - `lib/work-days.ts` — multi-day bookings cover working days only (`workRuns`,
    Mon-Fri until a setting exists: `workDaysFor`) and the calendar X cancels
    one day (`cancelDay`). See shipped-systems.md.
  - `lib/nav-intent.ts` for every deep link; day-plan / dispatch-week
    `parseSchedTime` / `parseSchedCrew` / `stripNoteParts` for 🕐/👷 notes.
  - Server: `lib/cron-auth.ts` `cronAuth`; `lib/payment-fulfillment.ts`
    `fulfillJobPayment` (load → record → review → alert; `notify: false |
    {excludeUserId}` — Record payment skips the recorder, bulk Paid alerts no
    one), `paymentFromCheckoutSession`, `recordJobRefund` (org-scoped);
    `lib/stripe-subscription.ts` (plan/status mapping for webhook +
    verify-subscription); `notify-server` `resolveRecipients` (callers pass
    audience + event, never query profiles); `lib/sms.ts` `sendSms` /
    `normalizePhone` (the only Twilio sender); `lib/anthropic-server.ts`
    `callClaude` (every Claude call: fallback + ai_usage logging, call_type
    also receipt/tax/render/transcribe) + the logged OpenAI helper.
  - Quest bonuses: a `quest_payouts` row with `bonus_amount 0` = DISMISSED
    (`isDismissedPayout`) — Payroll's ✕; counts as handled, never as a win.
  - `promo-timed.ts promoEnd` steps months in UTC (2026-11-10), so its test
    passes in any local time zone; it used to fail by 1 h in Central across
    the November DST change.

## Work order <-> quote lines (from the follow-ups list)

- ~~`customWorkOrder` drift~~ FIXED: work-order tasks carry `itemId` (their
  quote line's RoomItem.id, stamped by `makeGuide`, persisted in
  `rooms.workOrder`). `src/lib/work-order-sync.ts` `syncWorkOrder` (run by a
  QuoteForge effect + again in saveJob) is a three-way merge: a field the QUOTE
  changed flows into the task, a Guide-tab-only tweak is kept, a deleted line
  drops its task, a new line gets one, custom (`custom:true`) tasks and tasks
  removed on purpose (`woKnownIdsRef`) are left alone, legacy tasks re-link by
  text once. saveJob inherits `done` by itemId first, so renaming a line keeps
  its field checkmark. WorkVision pairs task ↔ quote line by itemId. Rules are
  covered by `src/__tests__/work-order-sync.test.ts`. Edits reach WorkVision /
  Jobs on SAVE (the work order lives in the saved blob).
