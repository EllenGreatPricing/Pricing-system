-- 003 Phase 2 (costing & pricing) and Phase 3 (sales analysis) tables.
-- Money numeric(18,4), percentages/rates numeric(9,6), quantities numeric(18,6).
-- Rates are stored as fractions (0.200000 = 20%).

CREATE TABLE ingredients (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                   text NOT NULL,
  category               text,
  purchase_qty           numeric(18,6),           -- informational: total bought
  purchase_unit          text NOT NULL,            -- unit of qty_per_pack
  pack_count             numeric(18,6) NOT NULL DEFAULT 1 CHECK (pack_count > 0),
  qty_per_pack           numeric(18,6) NOT NULL CHECK (qty_per_pack > 0),
  standard_unit          text NOT NULL,            -- unit recipes are costed in
  price                  numeric(18,4) NOT NULL CHECK (price >= 0),
  usable_qty             numeric(18,6),            -- in standard_unit, after trimming
  yield_pct              numeric(9,6),             -- 0-100
  yield_method           text CHECK (yield_method IN ('measured', 'estimated')),
  density_g_per_ml       numeric(18,6),
  costing_method         text NOT NULL DEFAULT 'latest' CHECK (costing_method IN ('latest', 'average')),
  price_date             date,
  supplier               text,
  -- derived by the recalculation service
  cost_per_standard_unit numeric(18,6),
  usable_unit_cost       numeric(18,6),
  stale                  boolean NOT NULL DEFAULT true,
  calculated_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  row_version            int NOT NULL DEFAULT 1
);
CREATE INDEX ingredients_business ON ingredients (business_id, lower(name));
SELECT app.add_touch_trigger('ingredients');
SELECT app.enable_tenant_rls('ingredients');

CREATE TABLE ingredient_prices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  ingredient_id  uuid NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  price          numeric(18,4) NOT NULL,
  effective_from date NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid
);
SELECT app.enable_tenant_rls('ingredient_prices');

CREATE TABLE recipes (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id              uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                     text NOT NULL,
  category                 text,
  batch_size               numeric(18,6),
  expected_output          numeric(18,6) NOT NULL CHECK (expected_output > 0),
  expected_saleable_output numeric(18,6) NOT NULL CHECK (expected_saleable_output > 0),
  output_unit              text NOT NULL DEFAULT 'portion',
  portion_size             text,
  version_no               int NOT NULL DEFAULT 1,
  status                   text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  -- derived
  ingredient_cost          numeric(18,4),
  packaging_cost           numeric(18,4),
  labour_cost              numeric(18,4),
  other_cost               numeric(18,4),
  batch_direct_cost        numeric(18,4),
  direct_cost_per_unit     numeric(18,4),
  ingredient_cost_per_unit numeric(18,4),
  calc_errors              jsonb,
  stale                    boolean NOT NULL DEFAULT true,
  calculated_at            timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  row_version              int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('recipes');
SELECT app.enable_tenant_rls('recipes');

CREATE TABLE recipe_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  recipe_id     uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  qty           numeric(18,6) NOT NULL CHECK (qty > 0),
  unit          text NOT NULL,
  line_cost     numeric(18,4),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  row_version   int NOT NULL DEFAULT 1
);
CREATE INDEX recipe_lines_ingredient ON recipe_lines (ingredient_id);
SELECT app.add_touch_trigger('recipe_lines');
SELECT app.enable_tenant_rls('recipe_lines');

CREATE TABLE direct_cost_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  recipe_id   uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('packaging', 'labour', 'other')),
  description text NOT NULL,
  qty         numeric(18,6) NOT NULL DEFAULT 1,
  unit_cost   numeric(18,4) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  row_version int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('direct_cost_items');
SELECT app.enable_tenant_rls('direct_cost_items');

CREATE TABLE expenses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  description    text NOT NULL,
  category       text,
  amount         numeric(18,4) NOT NULL,
  period         text NOT NULL,  -- 'YYYY-MM'
  classification text NOT NULL CHECK (classification IN ('overhead', 'direct')),
  cost_behaviour text NOT NULL DEFAULT 'unclassified' CHECK (cost_behaviour IN ('fixed', 'variable', 'unclassified')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  row_version    int NOT NULL DEFAULT 1,
  CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$')
);
SELECT app.add_touch_trigger('expenses');
SELECT app.enable_tenant_rls('expenses');

-- Monthly revenue used for the overhead recovery rate.
CREATE TABLE revenue_periods (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  period      text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  revenue     numeric(18,4) NOT NULL CHECK (revenue >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  row_version int NOT NULL DEFAULT 1,
  UNIQUE (business_id, period)
);
SELECT app.add_touch_trigger('revenue_periods');
SELECT app.enable_tenant_rls('revenue_periods');

CREATE TABLE overhead_rates (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  method            text NOT NULL CHECK (method IN ('historical', 'projected')),
  assessment_period text NOT NULL,  -- e.g. '2026-09..2026-11'
  total_overhead    numeric(18,4) NOT NULL,
  total_revenue     numeric(18,4) NOT NULL,
  rate              numeric(9,6) NOT NULL,
  approved          boolean NOT NULL DEFAULT false,
  approved_by       uuid,
  approved_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  row_version       int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('overhead_rates');
SELECT app.enable_tenant_rls('overhead_rates');

CREATE TABLE pricing (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  recipe_id             uuid NOT NULL UNIQUE REFERENCES recipes(id) ON DELETE CASCADE,
  target_margin         numeric(9,6) NOT NULL DEFAULT 0.2,
  rounding_step         numeric(18,4),
  rounding_mode         text NOT NULL DEFAULT 'up' CHECK (rounding_mode IN ('up', 'nearest', 'down')),
  current_price         numeric(18,4),
  proposed_price        numeric(18,4),
  evaluated_price_type  text NOT NULL DEFAULT 'rounded'
                        CHECK (evaluated_price_type IN ('current', 'proposed', 'suggested', 'rounded')),
  -- derived
  suggested_price       numeric(18,4),
  rounded_price         numeric(18,4),
  evaluated_price       numeric(18,4),
  overhead_rate         numeric(9,6),
  overhead_amount       numeric(18,4),
  total_cost            numeric(18,4),
  profit                numeric(18,4),
  actual_margin_pct     numeric(9,4),
  food_cost_pct         numeric(9,4),
  profitability_status  text,
  calc_errors           jsonb,
  stale                 boolean NOT NULL DEFAULT true,
  calculated_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  row_version           int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('pricing');
SELECT app.enable_tenant_rls('pricing');

CREATE TABLE competitors (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  recipe_id          uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  product            text NOT NULL,
  competitor         text NOT NULL,
  price              numeric(18,4) NOT NULL,
  portion_size       text,
  comparable         boolean NOT NULL DEFAULT true,
  source             text,
  observed_on        date,
  include_in_average boolean NOT NULL DEFAULT true,
  exclusion_reason   text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  row_version        int NOT NULL DEFAULT 1,
  CHECK (include_in_average OR exclusion_reason IS NOT NULL)
);
SELECT app.add_touch_trigger('competitors');
SELECT app.enable_tenant_rls('competitors');

CREATE TABLE sales_summaries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id  uuid REFERENCES recipes(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  period      text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  qty_sold    numeric(18,6) NOT NULL CHECK (qty_sold >= 0),
  revenue     numeric(18,4) NOT NULL CHECK (revenue >= 0),
  matched     boolean NOT NULL DEFAULT false,
  reviewed    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  row_version int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('sales_summaries');
SELECT app.enable_tenant_rls('sales_summaries');

CREATE TABLE analyses (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  type               text NOT NULL CHECK (type IN ('contribution', 'break_even', 'menu_engineering')),
  inputs             jsonb NOT NULL,
  outputs            jsonb NOT NULL,
  engine_version     text NOT NULL,
  costing_version_id uuid REFERENCES versions(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid
);
SELECT app.enable_tenant_rls('analyses');
