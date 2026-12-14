-- Fix list phase 4: costing.

-- L17: daily, fortnightly and one-off expenses.
ALTER TABLE expenses DROP CONSTRAINT expenses_frequency_check;
ALTER TABLE expenses ADD CONSTRAINT expenses_frequency_check
  CHECK (frequency IN ('daily', 'weekly', 'fortnightly', 'monthly', 'quarterly', 'annual', 'one_off'));

-- M5: the full breakdown for the suggested, rounded, current and proposed prices, side by side.
-- M13: allocated overhead and total cost for the whole batch.
ALTER TABLE pricing
  ADD COLUMN price_assessments    jsonb,
  ADD COLUMN overhead_per_batch   numeric(18,4),
  ADD COLUMN total_cost_per_batch numeric(18,4);

-- M7: packaging is bought once per business and used by many recipes.
CREATE TABLE packaging_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name           text NOT NULL,
  purchase_unit  text NOT NULL DEFAULT 'pack',
  pack_count     numeric(18,6) NOT NULL DEFAULT 1 CHECK (pack_count > 0),
  units_per_pack numeric(18,6) NOT NULL CHECK (units_per_pack > 0),
  price          numeric(18,4) NOT NULL CHECK (price >= 0),
  cost_per_unit  numeric(18,6) NOT NULL,
  supplier       text,
  notes          text,
  archived_at    timestamptz,
  archived_by    uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  row_version    int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX packaging_items_name ON packaging_items (business_id, lower(name)) WHERE archived_at IS NULL;
SELECT app.add_touch_trigger('packaging_items');
SELECT app.enable_tenant_rls('packaging_items');
GRANT SELECT, INSERT, UPDATE ON packaging_items TO egf_app;

ALTER TABLE direct_cost_items ADD COLUMN packaging_item_id uuid REFERENCES packaging_items(id);
CREATE INDEX direct_cost_items_packaging ON direct_cost_items (packaging_item_id) WHERE packaging_item_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.business_of(entity text, eid uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, app AS $$
DECLARE bid uuid;
BEGIN
  IF entity NOT IN ('submissions', 'documents', 'reports', 'ingredients', 'recipes',
                    'competitors', 'expenses', 'export_jobs', 'pricing', 'sales_summaries',
                    'packaging_items') THEN
    RAISE EXCEPTION 'unknown entity %', entity;
  END IF;
  EXECUTE format('SELECT business_id FROM %I WHERE id = $1', entity) INTO bid USING eid;
  RETURN bid;
END $$;
