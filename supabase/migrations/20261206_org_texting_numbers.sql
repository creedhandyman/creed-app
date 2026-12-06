-- A texting number for each business (lib/org-sms.ts). NOT RUN: waits for
-- Bernard's yes. Until it runs (and ORG_SMS_NUMBERS=1 is set), every text
-- goes from Creed's shared number exactly as before.
--
-- Its own table, not organizations columns, on purpose: owners can update
-- their organizations row from the app, and these fields decide which Twilio
-- account a business's texts go from. Members can READ their own row; only
-- the server (service role) writes it: the sign-up route saves the
-- application, the platform admin records the approved subaccount / number.

CREATE TABLE IF NOT EXISTS org_texting (
  org_id UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  -- none | requested | in_review | approved | needs_fix | off
  status TEXT NOT NULL DEFAULT 'none',
  -- standard (has an EIN) | sole_prop
  brand_type TEXT,
  -- What the business filled in on "Get a texting number" (brand + campaign
  -- registration details: legal name, EIN, address, contact, opt-in wording).
  application JSONB,
  requested_at TIMESTAMPTZ,
  -- Recorded by the platform admin once Twilio approves.
  subaccount_sid TEXT,
  messaging_service_sid TEXT,
  phone_number TEXT,
  -- Shown to the business when status = needs_fix.
  admin_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS org_texting_phone_number_key ON org_texting (phone_number) WHERE phone_number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS org_texting_subaccount_key ON org_texting (subaccount_sid) WHERE subaccount_sid IS NOT NULL;

ALTER TABLE org_texting ENABLE ROW LEVEL SECURITY;

-- Read-only for the business's own members. No INSERT / UPDATE / DELETE
-- policies: writes go through /api/texting/* with the service role.
DROP POLICY IF EXISTS org_texting_select ON org_texting;
CREATE POLICY org_texting_select ON org_texting FOR SELECT TO authenticated
  USING (org_id = auth_org_id());
