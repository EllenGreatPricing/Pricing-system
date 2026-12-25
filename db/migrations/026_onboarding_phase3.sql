-- 026 Client onboarding, phase 3: operating expenses, product sales information and projected
-- business figures. Actual figures go onto the existing records (expenses, sales_summaries).
-- Projected figures get tables of their own, so a projection can never be added to what
-- actually happened.

-- ── 1. Projected operating expenses ──────────────────────────────────────────
-- What a client expects to spend, entered under "Projected operating expenses". The amount and
-- payment frequency are kept as given (`frequency` is the client's own word for it);
-- `monthly_amount` is the comparable monthly figure, empty where the frequency has no set
-- conversion. The `expenses` table holds actual expenses only, and nothing reads the two together.
CREATE TABLE IF NOT EXISTS projected_expenses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  description    text NOT NULL,
  category       text,
  amount         numeric(18,4) NOT NULL CHECK (amount >= 0),
  frequency      text NOT NULL,
  monthly_amount numeric(18,4),
  period         text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  notes          text,
  source         text NOT NULL DEFAULT 'onboarding',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  row_version    int NOT NULL DEFAULT 1
);

-- ── 2. Projected business figures ────────────────────────────────────────────
-- One month of projected sales revenue and operating expenses, with what they are based on.
-- Used for a projected overhead rate (overhead_rates.method = 'projected'), never for a
-- historical one: actual revenue stays in revenue_periods and actual sales in sales_summaries.
CREATE TABLE IF NOT EXISTS projected_figures (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  period           text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  monthly_revenue  numeric(18,4) NOT NULL CHECK (monthly_revenue > 0),
  monthly_expenses numeric(18,4) NOT NULL CHECK (monthly_expenses >= 0),
  assumptions      text,
  source           text NOT NULL DEFAULT 'onboarding',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  row_version      int NOT NULL DEFAULT 1,
  UNIQUE (business_id, period)
);

SELECT app.add_touch_trigger('projected_expenses');
SELECT app.enable_tenant_rls('projected_expenses');
SELECT app.add_touch_trigger('projected_figures');
SELECT app.enable_tenant_rls('projected_figures');
GRANT SELECT, INSERT, UPDATE ON projected_expenses, projected_figures TO egf_app;

-- ── 3. Answers saved under the provisional forms ─────────────────────────────
-- "Operating costs" asked for a cost and its amount per month: the same answer under the new
-- form is that amount, paid monthly. The client adds the relevant period.
UPDATE submissions SET payload = jsonb_set(payload, '{expenses}', COALESCE((
         SELECT jsonb_agg((e - 'monthlyAmount') || jsonb_build_object('amount', e->>'monthlyAmount', 'frequency', 'Monthly'))
           FROM jsonb_array_elements(payload->'expenses') AS e
       ), '[]'::jsonb))
 WHERE section = 'operating_costs' AND jsonb_typeof(payload->'expenses') = 'array'
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'expenses') AS e WHERE e ? 'monthlyAmount');

-- "Sales by product" kept its month under `month`; it is the reporting period now.
UPDATE submissions SET payload = jsonb_set(payload, '{productSales}', COALESCE((
         SELECT jsonb_agg((x - 'month') || jsonb_build_object('period', x->>'month'))
           FROM jsonb_array_elements(payload->'productSales') AS x
       ), '[]'::jsonb))
 WHERE section = 'sales_history' AND jsonb_typeof(payload->'productSales') = 'array'
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'productSales') AS x WHERE x ? 'month');
