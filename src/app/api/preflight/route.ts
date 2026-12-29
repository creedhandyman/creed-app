import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/preflight — beta-readiness verification.
 *
 * One admin-gated URL that reports, in booleans, whether the production
 * deployment is beta-ready: required env vars present, Supabase migrations
 * applied, service role actually working (live read, not just var-set),
 * Stripe reachable. `ready:true` + empty `blockers` = good to go.
 *
 * Auth (same pattern as /api/payroll/auto-run): x-admin-token ===
 * ADMIN_PASSWORD, OR an owner/manager Supabase session JWT. This exposes
 * system state, so it must never be public.
 *
 * Guardrails: read-only (no writes, no money movement), presence BOOLEANS
 * only — never secret values — and every check is try/caught so one failure
 * can't 500 the whole report.
 *
 * Usage:
 *   curl -H "x-admin-token: $ADMIN_PASSWORD" https://www.creedhm.com/api/preflight
 */

// Required in every deployment. SMS/push vars are conditionally required below.
const REQUIRED_ENV = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "PORTAL_SESSION_SECRET",
  "CRON_SECRET",
  "ADMIN_PASSWORD",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const;

const SMS_ENV = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"] as const;
// One of these two is enough: a Messaging Service (preferred, carries the
// A2P 10DLC campaign) or a single sending number.
const SMS_SENDER_ENV = ["TWILIO_MESSAGING_SERVICE_SID", "TWILIO_FROM_NUMBER"] as const;
const PUSH_ENV = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "NEXT_PUBLIC_VAPID_PUBLIC_KEY"] as const;

// Migration checks. PostgREST doesn't expose information_schema, so each
// entry is verified by a read-only probe: select <column> from <table>
// limit 1 via the service role. Success = table + column exist; a
// 42P01/42703-style error = the migration hasn't run.
const DB_CHECKS: { key: string; table: string; column: string }[] = [
  { key: "receipts.items", table: "receipts", column: "items" },
  // organizations.brand_color intentionally NOT preflighted — it's an optional
  // branding migration; without it the app just defaults to #2E75B6 and nothing
  // breaks, so a missing brand_color should never block beta readiness.
  { key: "organizations.auto_payroll_enabled", table: "organizations", column: "auto_payroll_enabled" },
  { key: "membership_plans", table: "membership_plans", column: "id" },
  { key: "customer_memberships", table: "customer_memberships", column: "id" },
  { key: "recurring_jobs", table: "recurring_jobs", column: "id" },
  { key: "review_requests", table: "review_requests", column: "id" },
  { key: "notifications", table: "notifications", column: "id" },
  { key: "ai_usage", table: "ai_usage", column: "id" },
  { key: "cron_log", table: "cron_log", column: "id" },
  { key: "time_off_requests", table: "time_off_requests", column: "id" },
  { key: "equipment", table: "equipment", column: "id" },
  { key: "push_subscriptions", table: "push_subscriptions", column: "id" },
  { key: "price_corrections.zip", table: "price_corrections", column: "zip" },
  // Self-learning v2 — job-completion outcome capture. Without these the
  // completion write toasts "column does not exist" and the labor-hours
  // calibration (quoted-vs-actual ratios) has no data to learn from.
  { key: "price_corrections.source", table: "price_corrections", column: "source" },
  { key: "price_corrections.job_id", table: "price_corrections", column: "job_id" },
  { key: "price_corrections.created_at", table: "price_corrections", column: "created_at" },
  { key: "jobs.archived", table: "jobs", column: "archived" },
  { key: "time_entries.paid_at", table: "time_entries", column: "paid_at" },
  { key: "time_entries.job_id", table: "time_entries", column: "job_id" },
  { key: "profiles.photo_url", table: "profiles", column: "photo_url" },
  // Join approval — invite-link joiners wait as "pending" (RLS hides the
  // business from them) until an owner approves them in Ops → Team.
  { key: "profiles.status", table: "profiles", column: "status" },
  // Quote sent tracking (dashboard To send vs Waiting on customer).
  { key: "jobs.quote_sent_at", table: "jobs", column: "quote_sent_at" },
  // Automatic customer texts (supabase/migrations/20261109_automatic_texts.sql).
  { key: "sms_messages", table: "sms_messages", column: "id" },
  { key: "sms_opt_outs", table: "sms_opt_outs", column: "id" },
  { key: "organizations.auto_sms_enroute", table: "organizations", column: "auto_sms_enroute" },
  { key: "jobs.invoice_sent_at", table: "jobs", column: "invoice_sent_at" },
  { key: "schedule.reminder_sent_at", table: "schedule", column: "reminder_sent_at" },
  // Per-customer text consent (supabase/migrations/20261112_customer_text_consent.sql).
  { key: "customers.sms_consent", table: "customers", column: "sms_consent" },
  // Three-tier default switch (supabase/migrations/20261114_tiered_quotes_default.sql).
  { key: "organizations.tiered_quotes_default", table: "organizations", column: "tiered_quotes_default" },
  // Flat-price quotes default (supabase/migrations/20261119_flat_pricing.sql).
  { key: "organizations.flat_pricing", table: "organizations", column: "flat_pricing" },
  // Per-customer material specs (supabase/migrations/20261117_customer_material_specs.sql).
  { key: "material_specs", table: "material_specs", column: "id" },
  { key: "material_spec_items", table: "material_spec_items", column: "companions" },
  // Per-customer rates (supabase/migrations/20261228_customer_rates.sql).
  { key: "customer_rates", table: "customer_rates", column: "markup_pct" },
  // Original spec files (supabase/migrations/20261118_material_spec_files.sql).
  { key: "material_specs.files", table: "material_specs", column: "files" },
  // Store purchase prices (supabase/migrations/20261119_store_purchase_prices.sql).
  { key: "material_prices", table: "material_prices", column: "product_key" },
  { key: "material_price_history", table: "material_price_history", column: "line_hash" },
  { key: "material_spec_items.price_updated_at", table: "material_spec_items", column: "price_updated_at" },
  // Agent API keys + activity + work-order source (supabase/migrations/20261120_agent_api_keys.sql).
  { key: "api_keys", table: "api_keys", column: "key_hash" },
  { key: "api_activity", table: "api_activity", column: "tool" },
  { key: "jobs.external_id", table: "jobs", column: "external_id" },
  // "Sign in with Creed" for MCP (supabase/migrations/20261121_mcp_oauth.sql).
  { key: "api_keys.kind", table: "api_keys", column: "kind" },
  { key: "oauth_clients", table: "oauth_clients", column: "client_id" },
  // Dejavoo card payments (supabase/migrations/20261205_dejavoo_payments.sql).
  { key: "org_payment_processors", table: "org_payment_processors", column: "ecom_token_enc" },
  { key: "payment_attempts", table: "payment_attempts", column: "reference_id" },
  { key: "organizations.card_processor", table: "organizations", column: "card_processor" },
  { key: "oauth_codes", table: "oauth_codes", column: "code_hash" },
  // Two-way Google Calendar sync (supabase/migrations/20261122_google_calendar_sync.sql).
  { key: "google_calendar_links", table: "google_calendar_links", column: "sync_token" },
  { key: "google_calendar_events", table: "google_calendar_events", column: "event_id" },
  { key: "schedule.updated_at", table: "schedule", column: "updated_at" },
  // Quote-form spam held for review (supabase/migrations/20261123_lead_review.sql).
  { key: "lead_review", table: "lead_review", column: "reasons" },
  { key: "oauth_tokens", table: "oauth_tokens", column: "token_hash" },
];

async function isAuthorized(req: NextRequest): Promise<boolean> {
  // Path 1: shared admin token (works even when Supabase itself is broken —
  // which is exactly when you need this endpoint).
  const adminPw = process.env.ADMIN_PASSWORD;
  const token = req.headers.get("x-admin-token");
  if (adminPw && token && token === adminPw) return true;
  // Path 2: owner/manager Supabase session. requireOwner resolves the
  // profile via the service role, which throws when the key is missing —
  // treat any failure as unauthorized rather than 500ing the gate.
  try {
    const prof = await requireOwner(req);
    return !(prof instanceof NextResponse);
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const blockers: string[] = [];

  // ── Env presence (booleans only — never values) ──
  const env: Record<string, boolean> = {};
  for (const name of REQUIRED_ENV) {
    env[name] = !!process.env[name];
    if (!env[name]) blockers.push(`${name} missing`);
  }
  // SMS vars required only when the SMS channel is switched on.
  const smsEnabled = process.env.NOTIFY_SMS_ENABLED === "1";
  for (const name of SMS_ENV) {
    env[name] = !!process.env[name];
    if (smsEnabled && !env[name]) blockers.push(`${name} missing (NOTIFY_SMS_ENABLED=1 needs it)`);
  }
  for (const name of SMS_SENDER_ENV) env[name] = !!process.env[name];
  if (smsEnabled && !SMS_SENDER_ENV.some((n) => env[n])) {
    blockers.push("TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM_NUMBER missing (NOTIFY_SMS_ENABLED=1 needs one)");
  }
  // Push vars required only when push is (partially) configured — all three
  // must then be present or subscriptions/sends silently fail.
  const pushConfigured = PUSH_ENV.some((n) => !!process.env[n]);
  for (const name of PUSH_ENV) {
    env[name] = !!process.env[name];
    if (pushConfigured && !env[name]) blockers.push(`${name} missing (push is partially configured — set all three VAPID vars)`);
  }

  // ── Service role: live read, not just var-set ──
  let usingServiceRole = false;
  let svc: ReturnType<typeof serviceClient> | null = null;
  try {
    svc = serviceClient();
    const { error } = await svc.from("organizations").select("id").limit(1);
    usingServiceRole = !error;
    if (error) blockers.push(`service-role read failed: ${error.message}`);
  } catch {
    usingServiceRole = false;
    if (env.SUPABASE_SERVICE_ROLE_KEY) blockers.push("service-role client failed to initialize");
    // key missing is already a blocker from the env loop
  }

  // ── Migrations (read-only probes via service role) ──
  const db: Record<string, boolean> = {};
  if (svc && usingServiceRole) {
    const client = svc;
    const results = await Promise.all(
      DB_CHECKS.map(async (c) => {
        try {
          const { error } = await client.from(c.table).select(c.column).limit(1);
          return !error;
        } catch {
          return false;
        }
      }),
    );
    DB_CHECKS.forEach((c, i) => {
      db[c.key] = results[i];
      if (!results[i]) {
        blockers.push(
          c.key.includes(".")
            ? `${c.key} column missing — run its migration (see CLAUDE.md / creed_supabase_sql_library.sql)`
            : `${c.key} table missing — run its migration (see CLAUDE.md / creed_supabase_sql_library.sql)`,
        );
      }
    });
  } else {
    DB_CHECKS.forEach((c) => { db[c.key] = false; });
    blockers.push("migrations unchecked — service-role read must work first");
  }

  // ── Stripe reachability: one cheap authenticated read ──
  let stripeReachable = false;
  if (env.STRIPE_SECRET_KEY) {
    try {
      const Stripe = (await import("stripe")).default;
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
      await stripe.balance.retrieve();
      stripeReachable = true;
    } catch (e) {
      blockers.push(`Stripe API call failed with the configured key: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  }
  // key missing is already a blocker from the env loop

  const ready = blockers.length === 0;

  return NextResponse.json({
    ready,
    blockers,
    env,
    usingServiceRole,
    db,
    stripe: { reachable: stripeReachable },
    checkedAt: new Date().toISOString(),
  });
}
