-- Per-customer rates: what a customer is CHARGED on quotes when it differs
-- from the business rates (a property manager's negotiated labor rate). A
-- blank (NULL) column = the business rate. Never used for pay.
--
-- Org-scoped RLS like material_specs: everyone in the business can READ
-- (anyone who quotes needs them); only owners and managers can WRITE, and
-- only for a customer of their own business. Safe to re-run.

CREATE TABLE IF NOT EXISTS customer_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL,
  customer_id UUID NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
  labor_rate NUMERIC(10,2) CHECK (labor_rate IS NULL OR (labor_rate > 0 AND labor_rate <= 10000)),
  trip_fee NUMERIC(10,2) CHECK (trip_fee IS NULL OR (trip_fee >= 0 AND trip_fee <= 100000)),
  min_labor_hours NUMERIC(6,2) CHECK (min_labor_hours IS NULL OR (min_labor_hours >= 0 AND min_labor_hours <= 100)),
  markup_pct NUMERIC(6,2) CHECK (markup_pct IS NULL OR (markup_pct >= 0 AND markup_pct <= 1000)),
  updated_by UUID,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_rates_org_idx ON customer_rates (org_id);

ALTER TABLE customer_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customer_rates_select ON customer_rates;
CREATE POLICY customer_rates_select ON customer_rates FOR SELECT
  USING (org_id = auth_org_id());

DROP POLICY IF EXISTS customer_rates_insert ON customer_rates;
CREATE POLICY customer_rates_insert ON customer_rates FOR INSERT
  WITH CHECK (
    org_id = auth_org_id() AND auth_role() IN ('owner', 'manager')
    AND EXISTS (SELECT 1 FROM customers c WHERE c.id = customer_rates.customer_id AND c.org_id = auth_org_id())
  );

DROP POLICY IF EXISTS customer_rates_update ON customer_rates;
CREATE POLICY customer_rates_update ON customer_rates FOR UPDATE
  USING (org_id = auth_org_id() AND auth_role() IN ('owner', 'manager'))
  WITH CHECK (
    org_id = auth_org_id() AND auth_role() IN ('owner', 'manager')
    AND EXISTS (SELECT 1 FROM customers c WHERE c.id = customer_rates.customer_id AND c.org_id = auth_org_id())
  );

DROP POLICY IF EXISTS customer_rates_delete ON customer_rates;
CREATE POLICY customer_rates_delete ON customer_rates FOR DELETE
  USING (org_id = auth_org_id() AND auth_role() IN ('owner', 'manager'));

NOTIFY pgrst, 'reload schema';
