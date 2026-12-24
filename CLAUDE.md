# Creed App — Notes for Claude

If you're a fresh Claude session opening this repo, read this first. It's
the handoff doc, not user-facing copy.

## What this is

A Next.js 15 + React 19 + TypeScript app for handyman / field-service
crews. Multi-tenant. Customers run quotes, schedule, clock in, get paid
via Stripe. Backend is Supabase (Postgres + Auth + Storage + RLS).
Hosted on Vercel (**Pro** plan) — `main` auto-deploys. All the
`vercel.json` crons run (12 as of 2026-12-04; the file is the source of
truth), including the **hourly** `reviews/dispatch` and the every-10-min
`gcal/cron`:
Hobby caps cron frequency at once/day (an hourly schedule fails the
build), so hourly needs Pro. The old 2-cron Hobby *count* cap was
removed Jan 2026 (now 100/project on every plan), so the count is a
non-issue regardless of plan.

## Where things live

```
src/
  app/                    Next.js routes
    api/                  Server routes (Stripe, AI, billing, verify-payment)
    payment/success/      Post-Stripe redirect (server-verifies the session)
    status/, review/, s/  Public pages
  components/
    Icon.tsx              Lucide icon wrapper — single source of truth
    AppShell.tsx          Top-level page router for the logged-in app
    VerticalNav.tsx       The right-side / bottom nav with the logo button
    Toast.tsx, ConfirmModal.tsx
    Settings.tsx          Personal settings only (Account / General)
    BillingSettings.tsx   Stripe Connect + Subscription (used in Ops → Billing)
    BrandingSettings.tsx  Logo + business info (used in Ops → Settings)
    TeamSettings.tsx      Team roster + role/rate/photo edits (Ops → Team)
    screens/              The 14 main screens (one per nav tab + dash)
  lib/
    store.ts              Zustand store (auth, jobs, profiles, etc.)
    supabase.ts           db.get/post/patch/del helpers + auto org_id inject;
                          surfaces errors via window.__dbToast → store.showToast
    parser.ts             AI quote parsing (aiParsePdf / aiParseInspection),
                          validateQuote, makeGuide, extractZip
    types.ts              Shared interfaces (Job, Profile, Organization, …)
    i18n.ts               t() function; en + es translation maps
    print-template.ts     Shared header/footer/styles for ALL printed PDFs
    export-pdf.ts         Quote PDF (uses print-template)
    export-job-report.ts  Job completion report PDF (uses print-template)
  app/globals.css         Design tokens, button/card/input styles, animations
```

## Marketing site (`website/`)

A SEPARATE static Next.js app for creedhandyman.com (Bernard's own business
site), with its own package.json; every push to main deploys it too. Read
`docs/claude/marketing-site.md` before ANY work in `website/`, its DNS, the
`/contact` quote form or `/api/leads` CORS, or the per-city SEO pages.

## How this user works

- **Commits land on `main`.** No PRs. Every push triggers a Vercel
  redeploy that updates the app on their phone in ~1–2 minutes. The
  worktree at `.claude/worktrees/loving-jepsen-b540e0` is gitignored —
  used only as a place where `npm install` ran so we can type-check.
- **Workflow**: Edit/Write file in the main checkout → `cp` to worktree
  → `npx tsc --noEmit` in worktree → `git add` → `git commit` →
  `git push origin main`. Repeat.
- **No `.env.local` in the repo**, so we can't `npm run dev` locally;
  rely on Vercel deploy + the user's testing on their phone.
- **Don't run destructive git** (force-push, reset --hard) without
  explicit ask.
- **Edit, don't recreate.** This codebase has lots of inline-styled
  React, big files (QuoteForge.tsx ~2.2k lines). Surgical edits only.

## Conventions in the codebase

- **Styling**: globals.css holds tokens. Buttons are `.bb` (primary),
  `.br` (red/destructive), `.bg` (success), `.bo` (outline). Cards are
  `.cd`. Big glow action cards are `.cta` + a hue (`.glow-blue` /
  `.glow-red` / `.glow-green`) with `.ic` (icon tile) / `.tx b` (title) /
  `.tx small` (sub) inside — used by the dashboard Quote/Clock CTAs and the
  Time clock-in; don't re-inline the glow. Layout helpers `.row`, `.g2`,
  `.g4`, `.mt`, `.mb`, `.fi`.
- **Pop-ups**: use `className="sheet-overlay"` (backdrop) + `className="sheet"`
  (panel, add `cd` for card colors) from globals.css — bottom sheet on phones,
  centered card ≥700px. Don't inline the overlay's alignItems/padding or the
  panel's width/borderRadius (they'd override the classes). Never use
  `window.alert/confirm/prompt` — `store.showConfirm` / `showToast` in the app,
  an in-page sheet on public pages. Full-screen viewers (photo lightbox, quest
  confetti, the help guide) stay as they are.
- **Screen headers**: every main screen starts with `<TopBar title icon color onBack? right? />`
  (`components/TopBar.tsx`, styles `.topbar*` in globals.css): [back] [icon tile] TITLE … [right
  slot]. `color` = the screen's nav hue (VerticalNav TAB_COLOR); `onBack` only on screens reached
  from More / a deep link. Don't hand-roll a new title row.
- **Settings = short category lists (2026-11-09)**: both the personal Settings
  gear and Ops → Settings render `components/SettingsCategories.tsx` — a list of
  rows (icon · title · one-line "what's inside"); tapping one opens just that
  category's settings with a back button (phone back too). Add a new setting
  INSIDE the right category (or add a category), never as another long section.
  Personal: Profile · Notifications & calendar · Appearance · Password · Quest
  bonuses (owner). Business: Business info (logo/name/address/license/primary
  trade + licensed trades) · Brand & public card · Pricing & taxes (quote
  settings + trade rates) · Quote terms · Online booking · Customer messages
  (automatic texts, quote follow-up, review requests, text-messaging links) ·
  System check (platform admins).
  `BrandingSettings` takes `part="business" | "brand" | "texting"` to show one
  slice (no `part` = all). The setup checklist's "open Business settings" links
  land on the list, not a category.
- **Icons**: import from `<Icon name="..." />`. Curated set in
  `Icon.tsx`. Inline emoji in flowing copy (✅ status, ⭐ ratings) is
  fine; UI affordances should be Lucide.
- **DB writes**: `db.patch/post/del` already toast their own errors.
  Don't add try/catch wrapping just to toast — only catch when you
  need to react to the error.
- **org_id injection**: `db.post` auto-stamps `org_id` from
  localStorage. Pass it explicitly when the row is critical (receipts
  did this once after a hard-to-debug filter mismatch).
- **Status colors (ROYGBIV)**: quoted=red, accepted=orange,
  scheduled=yellow, active=green, complete=blue, invoiced=indigo,
  paid=violet. Shared `statusColor()` lives in `src/lib/status.ts`
  (lead = hot-pink, ranks before quoted); imported by Jobs, Schedule,
  WorkVision, CustomerDetail, and the portal. Promote to a real `.chip`
  in globals.css for read-only status pills.
- **Prints**: every PDF goes through `wrapPrint(brand, body)` in
  `print-template.ts`. Never write your own `<html>` boilerplate.
- **Translation**: prefer `t("key.path")` for new strings. Keys live
  in `src/lib/i18n.ts`. Add to both `en` and `es`.
- **One home per rule.** Most business rules have ONE owning module in
  `src/lib` (each with a test in `src/__tests__`): call it, never re-inline
  the logic. Read `docs/claude/code-rules.md` BEFORE touching any of these:
  - clock-in / clock-out / time entries: `clock.ts`, `clock-sync.ts` (never an
    unconditional end_time patch; pass `onlyIfOpen`)
  - pay: `pay.ts` (no `rate || 55` for pay)
  - quote price math: `pricing.ts priceCascade` / `pricingInputs`; saved quotes
    keep their rates (`readPricedRates`), never priced from current org rates
  - revenue / profit: `financials.ts profitSnapshot`
  - reading / writing `jobs.rooms`: `job-blob.ts`, `quote-blob.ts`,
    `quote-save.ts`, `job-write.ts patchBlob`, `job-serial.ts`
  - work order vs quote lines: `work-order-sync.ts syncWorkOrder`
  - multi-day bookings / the calendar X: `work-days.ts` (`workRuns` working days
    only, `cancelDay` one day)
  - AI quote safety nets (supplies, travel, testing note, owner warnings):
    `quote-review.ts`
  - also: job entries, job status transitions, job photos, SMS consent, trade
    classification, deep links (`nav-intent.ts`), schedule-note parsing, server
    helpers (cron auth, payment fulfillment, Stripe subscription, notify
    recipients, `sendSms`, `callClaude`), quest payout dismissal, `promoEnd`.

## Required env vars (Vercel)

Read `docs/claude/env-vars.md` before adding or changing an env var or
anything that reads one: Claude / OpenAI, Twilio + `NOTIFY_SMS_ENABLED` +
`ORG_SMS_NUMBERS`, `PORTAL_SESSION_SECRET` (REQUIRED: signs portal sessions
and quote-approval links), `NEXT_PUBLIC_SITE_URL` + the live Stripe webhook's
events, VAPID push, AppFolio agent, Resend, Google Calendar, Dejavoo
`PROCESSOR_CREDS_KEY`, Turnstile. Also when debugging "approval link is
invalid or expired", magic links on the wrong domain, or a bank payment that
never lands on the job.

## Reference docs (read on demand, not loaded by default)

These hold the detail that used to live in this file. Read the relevant
entry BEFORE changing that area; search the file for the feature name.
When you ship a feature or add a migration, add the entry THERE, not here.

- **`docs/claude/migrations.md`** — every Supabase migration the user runs
  by hand in the SQL editor, with its SQL / file name and whether it has
  been run in prod. Read before touching the schema, adding a migration,
  or debugging a "column does not exist" error. As of 2026-11-15 every
  listed migration is run in prod.
- **`docs/claude/shipped-systems.md`** — how each shipped feature works,
  where its code lives, and the rules it must keep. Read before changing
  any of: Customer pages: failures, resends, phone basics (2026-12-23) · Offline job screen: photos + notes (2026-12-23) · Drive-time aware scheduling (2026-12-23) · 30-minute job reminders (2026-12-04) · Change orders (2026-12-02) · Live job margin (2026-12-02) · Job timeline (2026-12-02) · Ask Grizz chat, phases 1-4 (2026-12-01) · Clarifying questions before pricing (2026-11-26) · Apply client spec preview (2026-11-17) · Quote line trades (2026-11-17) · Job summaries (2026-11-17) · Per-customer material specs (2026-11-17) · Follow-ups (2026-11-11) · Jobs that got lost (2026-11-11) · AI draft quotes for website leads (2026-10-24) · Quick Quote Voice Walk (2026-10-23) · Schedule alerts + phone-calendar feed (2026-10-23) · Desktop side menu (2026-10-21) · Dispatch Assistant — week route planner (2026-10-19) · Flip Mode — Phase 1 Deal Analyzer (2026-10-17) · Day-rhythm Home + calm polish pass (2026-10-12) · creedhm.com SEO (2026-10-08) · Signup / onboarding = ONE flow (2026-10-02) · PWA / offline (installable + offline reads) · Navigation (2026-10-02) · Shop (custom) quests (2026-10-08) · Vacant-turn inspections (2026-10-08, 87be489) · Fence inspection (2026-10-22, c2f0ec0) · Crew size + estimated days (2026-10-08) · Sending quotes (2026-10-02) · Good-Better-Best tiered quotes · Service list = organized templates (2026-10-21) · Drive tracking = Start drive + map (2026-10-19) · Edit-draft autosave for SAVED quotes (2026-10-12) · Quote PDF summary per option (2026-10-12) · Record an offline approval (2026-10-12) · Signed quotes print the customer's signature · Security hardening (`SECURITY-AUDIT.md` — local, untracked) · AI Render from the quote (`Creed_AI_Render_Enhancement`) · Operations remodel (from mockups) · Quests redesign (from mockup) · Shared in-app camera (`CameraModal.tsx`) · VoiceWalk camera redesign (bigger preview + overlaid checklist) · QuoteForge redesign (from mockup) · Schedule redesign (from mockup) · Time + WorkVision visual redesign (from mockups) · Nav per-tab colors + morphing More slot; dashboard "next check" · Notifications (in-app feed v1) · Jobs tab redesign (list → detail → sub-screens) · Nav + Dashboard redesign · Theme polish · Self-learning AI quoting · Models · Stripe Connect · Print template · Operations tabs · Icon system · Spanish (es).
- **`docs/claude/handoff-2026-10-28.md`** — notes saved from the old Creed dev,
  marketing and website chat sessions before they were deleted (2026-11-11).
  Read when picking up loose ends: standing owner rules (test accounts,
  text-first outreach, public-copy claims, platform fee), Play Store / keystore
  notes, open owner to-dos, features never tried on a real phone, known loose
  ends in the code. Leads to verify, not settled facts.
- **`docs/claude/code-rules.md`**: the one-home modules and the domain rules
  they keep (time tracking + clock sync, quote pricing cascade and its inputs,
  saved-quote rates, money rollups, quote / job blob read + write, the per-job
  write queue, work-order sync, photos, SMS consent, trade classify, server
  helpers). Read before changing clock, pay, quotes, pricing, financials, the
  job blob, work orders, texting or payments code.
- **`docs/claude/env-vars.md`**: every Vercel env var, what reads it and what
  breaks without it. Read before touching config, integrations or webhooks.
- **`docs/claude/marketing-site.md`**: the creedhandyman.com site in `website/`
  (deploy, DNS at Wix, site.ts, quote form, design gotchas, city pages).
- **`docs/claude/open-follow-ups.md`**: status of each recently shipped
  feature: what is NOT done, which SQL is still unrun, what env var it waits
  on, and what has not been tried on a real phone (Ask Grizz, clarifying
  questions, spam protection, Google Calendar sync, job summaries, material
  specs, flat pricing, Agent API, MCP OAuth, receipts, store prices, Dejavoo,
  material price matching, the 2026-11-10 walkthrough batch incl. the hidden
  Texts tab, quote PDF photos, notifications, small UI polish). Read when asked
  what's left or pending, before working on one of those features, and before
  telling Bernard something is live.
- **`docs/claude/customer-material-specs.md`** and
  **`docs/claude/dejavoo-payments.md`**: the plans behind per-customer material
  specs and Dejavoo card payments. Read before changing those features.

## Things that still bug me / open follow-ups

Per-feature status (what's not done, unrun SQL, untested on a phone) is in
`docs/claude/open-follow-ups.md`. Kept here because they apply to any change:

- i18n: Inspector UI + the location suite are translated (418ecf1;
  Inspector imports `t as tr` — its type-chip loop binds `t`). The
  quick-select preset chips are DELIBERATELY English-only: they write
  into item notes that feed the AI parser and the customer quote.
  Marketing.tsx no longer exists (superseded by website/, English by
  choice). Remaining untranslated: MoreHub tile names/subs, Quests
  micro-labels, portal (customer-facing, English for now).
- `tsconfig.tsbuildinfo` is gitignored but the worktree's local copy
  sometimes shows up in `git status -s`. Always add files explicitly,
  not `git add -A`.

## How to start a new chat

User can paste this into the new chat:

> Working on the Creed app. Read `CLAUDE.md` at the repo root for
> conventions and recent context. Current main branch is up to date
> with Vercel. What I want to work on next: …

That should bootstrap the context without re-explaining the whole
project.
