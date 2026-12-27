# Open follow-ups and feature status

Moved out of CLAUDE.md to keep it short. Same text, same rules: read it before working in this area.
Each entry says what shipped, what is NOT done, which SQL is still unrun and what has not been tried on a real phone.

## Things that still bug me / open follow-ups

- **Drive-time scheduling + offline photos / notes BUILT (2026-12-23), branch
  `burn/2026-12-23-drive-time`** - see shipped-systems.md. No migration, no new
  key. Not tried on a real phone, with the real map lookup or the real Supabase.
  Optional later: real road / traffic times (needs a routing service with a
  key); a version column on `jobs` so two phones can't collide on very big jobs
  either (a migration).

- **Ask Grizz chat, phases 1-4 SHIPPED (2026-12-01)** — Ask Grizz (the bear
  button in every screen header via `TopBar`, Home's Ask Grizz row with
  "Today's brief", and the More tile; ONE chat mounted by AppShell's
  `GrizzHost`, opened with `useGrizzUi().openChat`; optional read-aloud) is a
  chat for owner / manager: looks things up (incl. who's on the clock, profit,
  payroll due), and can schedule a job, move a visit, add a lead, add a note /
  set a status, draft a quote, or plan a whole week with the route planner
  (`plan_week`: built and written on the phone like Dispatch's Apply plan,
  through `lib/dispatch-apply.ts`), each ONLY after a tap on its confirm card
  (never run on the model's say-so; never marks complete, contacts a customer,
  takes money, pays crew or deletes). Grizz-only tools live in
  `lib/grizz/own.ts` + `tools.ts`. See shipped-systems.md. No migration. Not
  yet tried with the real AI or on a real phone; the mic is untested.
  Read-aloud (2026-12-02): `neural-voice.ts sayAnswer` is the one way the chat
  speaks: an opt-in on-device neural voice (Piper, one-time 63 MB download,
  free) when it's on the phone, else the phone's own voice. Voices are chosen
  by licence (joe / ald only) and `onnxruntime-web` stays pinned at 1.18.0.

- **Clarifying questions before pricing SHIPPED (2026-11-26)** — Quick Quote /
  lead review asks 3-5 price-changing questions before Generate prices; skipped
  ones print on the quote as assumptions (`blob.assumptions`); agent
  `draft_quote` returns `needs_answers` first. See shipped-systems.md. No
  migration. Not yet tried on a real phone.

- **Quote-form spam protection SHIPPED (2026-11-23)** — honeypot + 3 s timer,
  per-address / per-email limits, solicitation classifier (+ AI for borderline),
  held requests in Jobs → "held as possible spam" with one-tap restore,
  optional Turnstile. See shipped-systems.md. SQL `20261123_lead_review.sql`
  NOT run yet (until then held requests become quiet, tagged leads).

- **Google Calendar two-way sync SHIPPED (2026-11-22)** — see
  shipped-systems.md. SQL `20261122_google_calendar_sync.sql` NOT run yet;
  needs the Google env vars + OAuth client. Same day: the .ics subscribe feed
  now writes UTC times (it was floating, so Google showed jobs 5–6 h early).
  Not done: visits moved in Google don't send the crew schedule alerts.

- **Job summaries SHIPPED (2026-11-17)** — one line on each job card, a
  paragraph on the job screen, built from the quote lines on read (leads use
  their request), owner-editable (`rooms.summaryEdit`); see shipped-systems.md.
  No migration.

- **Per-customer material specs SHIPPED (2026-11-17)** — see shipped-systems.md
  "Per-customer material specs". Needs the SQL
  `20261117_customer_material_specs.sql` (Bernard applying it separately);
  until then the customer card says "not set up" and quoting is unchanged.
  File upload (photos, every sheet, long / scanned PDFs, original file kept)
  added 2026-11-18; its SQL `20261118_material_spec_files.sql` is NOT run yet.
  Not done: old Excel `.xls` (save as .xlsx / CSV); a scanned PDF with no text
  layer over 3 MB can't be read.

- **Flat-price quotes SHIPPED (2026-11-19)** — customers see one price per
  line, never hours / hourly rate (PDF, /status, portal, invoice); org default
  + per-quote switch; see shipped-systems.md. SQL `20261119_flat_pricing.sql`
  has been run (2026-11-19).

- **Agent API SHIPPED (2026-11-20)** — per-business API keys (Ops → Settings →
  AI assistant connection: name, scopes, shown once, Replace key, revoke, last
  used, recent activity) for 5 tools — find_customer, add_work_order (→ lead),
  draft_quote (draft only), get_open_slots, schedule_job — served as REST
  `/api/agent/v1/<tool>` AND MCP `/api/mcp`, one shared runner
  (`lib/agent/server.ts runTool`: scope → rate limit → tool → api_activity).
  Business ALWAYS from the key. See shipped-systems.md "Agent API". SQL
  `20261120_agent_api_keys.sql` has been run (2026-11-20). 2026-11-22: 10
  more tools (business_summary, list_schedule, list_jobs, get_job,
  list_customers, get_customer, list_quotes, get_quote, list_invoices,
  update_job) + scopes jobs:read / jobs:write / billing:read (no migration);
  get_open_slots explains empty days.

- **Sign in with Creed (MCP OAuth 2.1) SHIPPED (2026-11-21)** — so the MCP
  server can be a claude.ai custom connector: RFC 9728 / 8414 metadata under
  `/.well-known/`, open client registration, PKCE S256, consent screen
  `/oauth/authorize` (owner/manager signs in, picks business + scopes). The
  approved connection is an `api_keys` row with kind 'oauth', so it lists,
  revokes and logs like a key; pasted keys still work. See shipped-systems.md
  "Sign in with Creed". SQL `20261121_mcp_oauth.sql` NOT run yet.

- **Receipts keep their item list SHIPPED (2026-11-21)** — tap a saved receipt
  in Jobs → Receipts to reopen the scanned items; see shipped-systems.md
  ("Receipts keep their item list"). SQL `20261124_receipt_items.sql` has been
  run (2026-11-21). Not yet tried on a real phone.

- **Store purchase prices SHIPPED (2026-11-19)** — Home Depot / Lowe's
  purchase exports + receipts → org prices (newest per product, with history)
  + matching customer spec items; see shipped-systems.md. SQL
  `20261119_store_purchase_prices.sql` run in prod 2026-11-20. Scanned
  receipts (HD / Lowe's / Menards / other supply stores) now log every line
  item there too (`lib/receipt-lines.ts`, `/api/receipts/log-items`); not yet
  tried on a real receipt photo. Lowe's Pro's export has no item lines
  (orders only); Lowe's prices come from receipts.

- **Dejavoo / iPOSpays card payments BUILT v1 (2026-12-05); sandbox sale
  works (2026-12-26). Not tried: refund / void, decline, live credentials.** A business with Dejavoo ON (Ops → Settings → Payments: TPN,
  API key, Secret key, Ecom token, Sandbox/Live, Test) gets Hosted Payment
  Page links from the SAME `/api/checkout` (so `/pay` + Collect now QR,
  `/status`, invoice texts all follow); confirmed only by re-querying
  queryPaymentStatus, then the shared `fulfillJobPayment` (ledger key
  `dv_<reference>`); refunds / voids on the job screen via iPOS Transact →
  `recordJobRefund`. SQL `20261205_dejavoo_payments.sql` run 2026-12-11; Vercel
  env `PROCESSOR_CREDS_KEY` set 2026-12-26. FEED (CloudPOS / terminal charges) is
  phase 2; Tap to Pay not now. Details, deviations from the plan, open
  questions: `docs/claude/dejavoo-payments.md`.

- **DONE 2026-12-05 (commit 3b1c449): material price lookup matches on
  one shared word.** Receipt / store prices now need 2 shared words, tool
  rows are skipped, tool detection widened. Original note: A quote's material "Hole saw / drill bit" pulled $113.48
  from a price_corrections row "Lowe's: Drill" (a June receipt — a TOOL
  purchase). The bad row is already deleted in Supabase; the fix is the logic.
  Likely spot: `lib/quote-grounding.ts rankByRequest` (via `receiptPricesFrom`)
  — a 1-2 word candidate qualifies when ALL its words match
  (`sharedCount === ts.length`), so a one-word item like "Drill" matches any
  request finding containing "drill". Confirm that's the path that priced the
  line before changing it. Wanted: (1) require a stronger name match than one
  common word; (2) tool purchases never learned as material prices — filter
  them when receipts are learned (`lib/receipt-scan.ts learnFromReceipt`) and/or
  when read (`NOT_MATERIAL` in quote-grounding). Add a regression test.
  DONE 2026-11-20: part (2) at learn time (`learnFromReceipt` uses
  `receipt-lines.ts learnableItems`: no tools, fees, returns). Part (1), the
  one-shared-word match, is still open.

- **Walkthrough batch 1 (2026-11-10)**: (1) **Texts tab hidden** — texting isn't
  live yet. `lib/texts-client.ts TEXTS_TAB_VISIBLE = false` hides the side-menu
  item, the More hub tile, the unread dot and its poll; the screen still opens
  from a text-reply notification, and the job / customer Texts cards are
  unchanged. Flip the constant to bring the tab back. (2) **Schedule**: tapping
  a JOB in Week or Day view opens a job sheet (`visitCard` — Edit / Open job /
  Start / On the way buttons, the same card as the selected-day list); tapping
  the rest of a Week day row still drills into Day view. (3) **Dispatch tab**
  opens on just "Plan the week": `components/Fold.tsx` (collapsed header row,
  body rendered only while open) wraps "Crew right now · map" (the live crew
  rows + `<CrewMap embedded />`, the same map as the Crew Map screen), "Needs
  scheduling" and "This week · by tech". Folds start closed for owner/manager
  and open for crew (who have nothing else on the tab). The worker-filter row
  and the day-detail / Print / Start card are hidden on Dispatch. (4) **Jobs →
  Receipts & photos**: an X on each job photo (owner/manager, one confirm)
  removes it via `lib/job-write.ts removePhoto` through `patchBlob`, so it is
  written onto the server's blob and stays removed. The file itself stays in
  the bucket. (5) **Lead → Build quote no longer auto-runs the AI**: QuoteForge
  opens Quick Quote holding the prospect's request (`leadReview`: gold card,
  "Customer's request" label), the owner reads / edits it, and Generate builds
  from the edited text. The saved `leadDescription` keeps the customer's
  original words. Unchanged: a lead that already has a server AI draft
  (`leadDraft`, CTA "Review draft quote") still opens that draft, which was
  built from the original request.

- **Quote PDF photos (2026-11-10)**: the PDF downloads each photo at its stored
  size, so it now shows at most `MAX_PDF_PHOTOS` (12, before photos first;
  `export-pdf.ts pdfPhotos`), and the print page (`print-template.ts`) REMOVES
  any image still loading after 6 s before it prints (printing half-loaded left
  phones stuck on the preview, unable to save). Work mode shrinks library
  uploads to 1600px like the camera. NOT done: photos already stored at full
  size are still heavy (they'd need re-processing in storage), and deleting a
  photo from a quote does not delete its file from the bucket.

- **Notifications follow-ups**: the in-app feed shipped (see
  `docs/claude/shipped-systems.md`). Remaining: (a) flip `NOTIFY_SMS_ENABLED=1` on Vercel + verify a
  real text lands once a tech has a phone on file; (b) web push (PWA +
  VAPID) — **SHIPPED** (`2d56e34`); activate via the VAPID env vars + the
  push_subscriptions migration (iOS needs the PWA installed to home screen);
  (c) bell only lives on the dashboard — add to MoreHub /
  other topbars if wanted; (d) feed is poll-based (15s `loadAll`) — could
  move to Supabase realtime; (e) more event types (status changes, review
  landed, payment received).
- Dashboard fill-height `min-height: calc(100dvh - 150px)` is an estimate
  — nudge the `150px` if it scrolls or leaves a sliver.
- More hub role gate SHIPPED (9d8e9a1): techs don't see Customers, and
  their Operations tile reads "Time Off" (routes to Ops, which roots
  non-admins at HR).
- Jobs Phase-3 polish: before/after photo grid on the Receipts screen +
  work-order per-item camera / Add item.
