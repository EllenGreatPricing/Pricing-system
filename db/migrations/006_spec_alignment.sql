-- 006 Alignment with the master specification (v1.0) and audit fixes.
-- Additive except for the engagement-status and costing-method value sets.

-- FORCE ROW LEVEL SECURITY also binds a non-superuser owner; data fixes below need to see every row.
SELECT set_config('app.role', 'super_admin', true);

-- ── Engagement statuses (spec 1.8) ──────────────────────────────────────
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_engagement_status_check;
UPDATE businesses SET engagement_status = CASE engagement_status
  WHEN 'enquiry' THEN 'new_client'
  WHEN 'proposal_sent' THEN 'new_client'
  WHEN 'contracted' THEN 'new_client'
  WHEN 'onboarding_sent' THEN 'onboarding_initiated'
  WHEN 'onboarding_in_progress' THEN 'information_pending'
  WHEN 'correction_requested' THEN 'information_pending'
  WHEN 'submitted' THEN 'information_submitted'
  WHEN 'under_review' THEN 'under_internal_review'
  WHEN 'validated' THEN 'assessment_in_progress'
  WHEN 'costing_in_progress' THEN 'assessment_in_progress'
  WHEN 'report_released' THEN 'ready_for_handover'
  ELSE engagement_status END;
ALTER TABLE businesses ALTER COLUMN engagement_status SET DEFAULT 'new_client';
ALTER TABLE businesses ADD CONSTRAINT businesses_engagement_status_check CHECK (engagement_status IN (
  'new_client', 'onboarding_initiated', 'information_pending', 'information_submitted',
  'under_internal_review', 'assessment_in_progress', 'internal_review_and_approval', 'ready_for_handover',
  'client_workspace_activated', 'completed', 'suspended', 'archived'));

-- ── Sessions and recovery ───────────────────────────────────────────────
-- Refresh tokens now expire after an idle window; the session as a whole has an absolute limit.
ALTER TABLE refresh_tokens ADD COLUMN session_started_at timestamptz NOT NULL DEFAULT now();

-- One-time recovery codes so a lost authenticator never depends on the developer (spec 1.10).
CREATE TABLE staff_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id   uuid NOT NULL REFERENCES staff_accounts(id) ON DELETE CASCADE,
  code_hash  text NOT NULL UNIQUE,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_recovery_codes_staff ON staff_recovery_codes (staff_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_recovery_codes TO egf_app;

-- An Admin's authorisation for a business can now be withdrawn.
GRANT DELETE ON business_access TO egf_app;

-- ── Onboarding ──────────────────────────────────────────────────────────
ALTER TABLE submissions ADD COLUMN imported_at timestamptz;

-- ── Ingredients (spec 2.1.2, 2.1.8, 2.1.9) ──────────────────────────────
ALTER TABLE ingredients
  ADD COLUMN notes             text,
  ADD COLUMN loss_pct          numeric(9,6),
  ADD COLUMN purchased_std_qty numeric(18,6),
  ADD COLUMN calc_errors       jsonb;
ALTER TABLE ingredients DROP CONSTRAINT IF EXISTS ingredients_costing_method_check;
ALTER TABLE ingredients ALTER COLUMN costing_method DROP DEFAULT;
UPDATE ingredients SET costing_method = CASE
  WHEN usable_qty IS NOT NULL THEN 'direct_usable'
  WHEN yield_pct IS NOT NULL THEN 'yield_adjusted'
  ELSE 'standard' END;
ALTER TABLE ingredients ALTER COLUMN costing_method SET DEFAULT 'standard';
ALTER TABLE ingredients ADD CONSTRAINT ingredients_costing_method_check
  CHECK (costing_method IN ('standard', 'yield_adjusted', 'direct_usable'));

-- ── Recipes and direct costs (spec 2.2.2, 2.3.3, 2.9.5) ─────────────────
ALTER TABLE recipes
  ADD COLUMN description             text,
  ADD COLUMN preparation             text,
  ADD COLUMN notes                   text,
  ADD COLUMN packaging_cost_per_unit numeric(18,4),
  -- true when figures moved after the last approval (an input changed underneath it)
  ADD COLUMN changed_since_approval  boolean NOT NULL DEFAULT false;

ALTER TABLE direct_cost_items
  ADD COLUMN purchase_qty   numeric(18,6),
  ADD COLUMN purchase_price numeric(18,4);

-- ── Overhead (spec 2.4.2, 2.4.5, 2.4.6) ─────────────────────────────────
ALTER TABLE expenses
  ADD COLUMN frequency      text NOT NULL DEFAULT 'monthly'
             CHECK (frequency IN ('weekly', 'monthly', 'quarterly', 'annual')),
  ADD COLUMN monthly_amount numeric(18,4),
  ADD COLUMN notes          text;
UPDATE expenses SET monthly_amount = amount;

ALTER TABLE overhead_rates
  ADD COLUMN assumptions    text,
  ADD COLUMN effective_from date,
  ADD COLUMN notes          text,
  ADD COLUMN source         jsonb;

-- ── Pricing and competitors (spec 2.7.2, 2.8.6, 2.8.7) ──────────────────
ALTER TABLE pricing
  ADD COLUMN packaging_cost_pct numeric(9,4),
  ADD COLUMN overhead_pct       numeric(9,4),
  ADD COLUMN direct_cost_pct    numeric(9,4),
  ADD COLUMN total_cost_pct     numeric(9,4),
  ADD COLUMN margin_status      text;

ALTER TABLE competitors
  ADD COLUMN location text,
  ADD COLUMN notes    text;

-- ── Sales (spec 3.8: corrections keep the earlier record) ───────────────
ALTER TABLE sales_summaries
  ADD COLUMN voided_at timestamptz,
  ADD COLUMN voided_by uuid;

-- Consultant observations per product and period (spec 3.5.5).
CREATE TABLE menu_observations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  period      text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  observation text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  row_version int NOT NULL DEFAULT 1,
  UNIQUE (business_id, product_id, period)
);
SELECT app.add_touch_trigger('menu_observations');
SELECT app.enable_tenant_rls('menu_observations');
GRANT SELECT, INSERT, UPDATE ON menu_observations TO egf_app;

-- ── Reports (spec 1.12, 1.13, 3.7) ──────────────────────────────────────
-- A revised report is a new row in the same series; earlier versions stay readable.
ALTER TABLE reports
  ADD COLUMN series_id     uuid,
  ADD COLUMN supersedes_id uuid REFERENCES reports(id),
  ADD COLUMN period        text CHECK (period IS NULL OR period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  ADD COLUMN observations  text;
UPDATE reports SET series_id = id;
ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_type_check;
ALTER TABLE reports ADD CONSTRAINT reports_type_check CHECK (type IN (
  'costing', 'pricing', 'profitability', 'summary',
  'sales_performance', 'product_profitability', 'break_even', 'menu_engineering', 'dashboard'));
