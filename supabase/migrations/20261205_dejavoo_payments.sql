-- Dejavoo / iPOSpays card payments (2026-12-05). Safe to re-run.
--
-- A business can take cards through its own Dejavoo merchant account (TPN)
-- instead of Stripe: Hosted Payment Page pay links + QR, confirmed server-side
-- with Query Payment Status, refunds / voids through iPOS Transact.
-- Plan + API facts: docs/claude/dejavoo-payments.md.
--
-- RLS is ON with NO client policies on both new tables: only server routes
-- (service role) read or write them. Credentials are AES-256-GCM encrypted
-- with the Vercel env PROCESSOR_CREDS_KEY before they are stored.

-- 1. Each business's Dejavoo credentials.
CREATE TABLE IF NOT EXISTS org_payment_processors (
  org_id            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  processor         TEXT NOT NULL DEFAULT 'dejavoo' CHECK (processor IN ('dejavoo')),
  environment       TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'live')),
  tpn               TEXT,                    -- 12-digit terminal number (not secret)
  api_key_enc       TEXT,
  secret_key_enc    TEXT,
  ecom_token_enc    TEXT,
  api_key_last4     TEXT,                    -- "saved · ends in 1234" hints only
  ecom_token_last4  TEXT,
  enabled           BOOLEAN NOT NULL DEFAULT false,
  jwt_enc           TEXT,                    -- cached iPOSpays auth token (encrypted)
  jwt_expires_at    TIMESTAMPTZ,
  updated_by        UUID,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, processor)
);
ALTER TABLE org_payment_processors ENABLE ROW LEVEL SECURITY;

-- 2. One row per pay link Creed makes. The ledger row it becomes is keyed
--    payments.stripe_session_id = 'dv_' || reference_id (UNIQUE already), so
--    the callback, the return page and a retry record it once.
CREATE TABLE IF NOT EXISTS payment_attempts (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_id          TEXT NOT NULL UNIQUE,      -- our transactionReferenceId
  org_id                UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id                UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  processor             TEXT NOT NULL DEFAULT 'dejavoo',
  environment           TEXT NOT NULL DEFAULT 'sandbox',
  amount_cents          INTEGER NOT NULL CHECK (amount_cents > 0),
  tip_cents             INTEGER NOT NULL DEFAULT 0,
  kind                  TEXT NOT NULL DEFAULT 'payment',
  callback_secret_hash  TEXT NOT NULL,             -- SHA-256 of the per-link callback secret
  hpp_token             TEXT,                      -- the link's `t` (Cancel Payment Link)
  pay_url               TEXT,
  status                TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'paid', 'failed', 'cancelled')),
  status_message        TEXT,
  processor_txn_id      TEXT,
  processor_rrn         TEXT,
  card_brand            TEXT,
  card_last4            TEXT,
  refunded_cents        INTEGER NOT NULL DEFAULT 0,
  refund_count          INTEGER NOT NULL DEFAULT 0,
  refund_lock_until     TIMESTAMPTZ,               -- one refund at a time per payment
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at            TIMESTAMPTZ,
  paid_at               TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS payment_attempts_job_idx ON payment_attempts (job_id, status);
ALTER TABLE payment_attempts ENABLE ROW LEVEL SECURITY;

-- 3. Which processor takes the business's cards (readable by the app, holds
--    no secret). Set by the server when Dejavoo is switched on / off.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS card_processor TEXT NOT NULL DEFAULT 'stripe';
