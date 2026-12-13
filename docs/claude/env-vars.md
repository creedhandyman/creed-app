# Required env vars (Vercel)

Moved out of CLAUDE.md to keep it short. Same text, same rules: read it before working in this area.

## Required env vars (Vercel)

- `ANTHROPIC_API_KEY` — Claude API for AI quoting / inspections.
- `OPENAI_API_KEY` — OpenAI Whisper transcription. Used by
  `/api/transcribe` for the Voice Walk feature's continuous-recording
  flow (MediaRecorder → Whisper → AI). Without it, Voice Walk falls
  back to Web Speech transcripts (incomplete on iOS Safari but
  functional on desktop Chrome).
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_MESSAGING_SERVICE_SID`
  (preferred: the A2P 10DLC campaign's Messaging Service) or
  `TWILIO_FROM_NUMBER` — the only Twilio sender is `lib/sms.ts`
  (`smsConfigured()` says whether texting can work).
- `NOTIFY_SMS_ENABLED` — set to `"1"` to turn ON the SMS channel for
  notifications (job-assigned / new-lead). Unset/`"0"` = in-app feed only
  (the v1 default — texting is the fast-follow). Reuses the existing
  `TWILIO_*` creds. `src/lib/notify-server.ts` reads it.
- `PORTAL_SESSION_SECRET` — **REQUIRED** HMAC secret (any long random
  string, e.g. `openssl rand -hex 32`). Signs BOTH the customer-portal
  session cookie (`lib/portal-session.ts`) and the quote-approval token
  (`lib/job-token.ts`); both THROW if it's unset (no default, by design).
  Without it: the customer portal can't establish a session, AND the
  /status "Approve & Sign" fails with "this approval link is invalid or
  expired" — because `/api/status-link` minting throws, so `getStatusLink`
  silently drops the token from the owner's Send-Quote link. Use the SAME
  value across all environments or previously-sent links/sessions stop
  validating. (The token is a stable HMAC of the job id — no expiry — so
  "expired" in that error really means "no/!matching token".)
- `NEXT_PUBLIC_SITE_URL` — canonical app origin. `src/lib/site-url.ts`
  defaults to `https://www.creedhm.com` (the apex `creedhm.com` once had no TLS
  cert; it serves fine as of 2026-10-15 — the live Stripe webhook
  `we_1TLVCV…` posts to `https://creedhm.com/api/stripe/webhook` and listens to
  7 events: checkout.session.completed, customer.subscription.created/updated/
  deleted, invoice.paid, invoice.payment_failed, charge.refunded — `www` is the served origin, matching the Stripe routes' hardcoded
  fallback). Bank transfer (ACH) checkout also needs
  checkout.session.async_payment_succeeded and
  checkout.session.async_payment_failed added to that endpoint, plus ACH
  Direct Debit turned on in the Stripe dashboard; without them a bank payment
  never lands on the job. Card on file also needs payment_intent.succeeded
  on that endpoint, so a saved-card charge whose request died is still
  recorded. SEO metadata does NOT follow this env var: `app/layout.tsx`'s
  `metadataBase`, every marketing page's canonical, robots.txt and the sitemap
  use `src/lib/seo.ts` `SEO_ORIGIN` (hardcoded `https://www.creedhm.com`).
  **Portal magic-link emails/texts derive their origin from this**, via
  `src/lib/site-url.ts` `portalRedeemUrl()` — NOT the request `Host`/`Origin`
  header. This is a security fix: a spoofed Host on the PUBLIC
  `/api/portal/request-link[-email]` endpoints must not be able to point a
  customer's one-time link at an attacker domain (open-redirect → token theft).
  All three minting routes (`request-link`, `request-link-email`, `send-link`)
  use it. If this is set wrong, magic links point at the wrong domain.
- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` — Web Push
  (notifications). Generate with `npx web-push generate-vapid-keys`;
  `VAPID_SUBJECT` is a `mailto:` (defaults to creedhandyman@gmail.com). Also set
  `NEXT_PUBLIC_VAPID_PUBLIC_KEY` to the **same** public key (the browser needs it
  to subscribe). Push send (`lib/notify-server.ts`) is a no-op until these are
  set; the in-app feed + SMS are unaffected. iOS only delivers web push to an
  **installed** PWA (Add to Home Screen, 16.4+), not a Safari tab.
- `APPFOLIO_AGENT_SECRET` / `APPFOLIO_AGENT_ORG_ID` — the AppFolio
  work-order agent's server-to-server endpoint (`/api/appfolio`, GET =
  upcoming jobs/schedule for slot proposals, POST = import one confirmed
  WO as a scheduled job + schedule entry, idempotent on the WO#). Bearer
  `APPFOLIO_AGENT_SECRET` auths it (fails closed when unset — the route
  just 401s, so leaving these unset disables the feature safely);
  `APPFOLIO_AGENT_ORG_ID` pins which org imports land in, server-side.
  Mark the SECRET as Sensitive in Vercel (write-only); the org id is a
  plain variable so it can be eyeballed later. Not in the preflight
  required-env list on purpose — it's optional, like Twilio.
- `RESEND_API_KEY` / `RESEND_FROM_EMAIL` — email via Resend (`lib/email.ts`).
  Email campaigns also read `RESEND_CAMPAIGN_FROM` (optional; the address on
  the campaign From line, shown as "Business Name <address>"; falls back to
  `RESEND_FROM_EMAIL`) and `RESEND_WEBHOOK_SECRET` (the `whsec_…` signing
  secret of the Resend webhook pointed at `/api/resend/webhook`; the route
  401s without it, so opens / clicks / bounces just aren't recorded).
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — Google Calendar two-way sync
  (Google Cloud OAuth client, Web, redirect URI
  `https://www.creedhm.com/api/gcal/callback`, Calendar API enabled). Optional
  `GOOGLE_TOKEN_KEY` encrypts stored Google tokens (else derived from
  `PORTAL_SESSION_SECRET`; changing either forces a reconnect). Unset = the
  Settings card says sign-in isn't set up.
- `PROCESSOR_CREDS_KEY` — encrypts each business's Dejavoo (iPOSpays)
  credentials (`lib/processor-creds.ts`, AES-256-GCM). Any long random string
  (`openssl rand -hex 32`), mark Sensitive. No fallback: unset = Dejavoo can't
  be switched on (Stripe unaffected). Changing it makes saved credentials
  unreadable (owners re-enter them).
- `ORG_SMS_NUMBERS` — set to `"1"` to turn on per-business texting numbers
  (`lib/org-sms.ts`, 2026-12-06): Settings → Customer messages gets "Your own
  texting number" (sign-up for the carrier registration), System check gets
  the admin panel, and a business marked approved there sends its automatic
  texts from its own Twilio subaccount. Unset = everything on Creed's shared
  number, as before. Needs migration `20261206_org_texting_numbers.sql`.
- `TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY` — optional
  Cloudflare Turnstile on the public quote forms. OFF unless the secret is
  set; when on, set the site key in BOTH the app env and
  `website/src/lib/site.ts LEADS.turnstileSiteKey`, and list creedhm.com +
  creedhandyman.com as widget hostnames, or every quote request is refused.
- (Stripe / Supabase keys per existing setup.)
