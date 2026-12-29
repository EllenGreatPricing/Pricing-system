-- 027 Food costing and pricing engine, part 1: ingredient costing.
-- Reworks the existing ingredient records in place. Every ingredient keeps its price, its
-- quantities, its unit costs and its recipe lines; nothing here changes a calculated figure.

-- FORCE ROW LEVEL SECURITY also binds a non-superuser owner; the fills below need to see every row.
SELECT set_config('app.role', 'super_admin', true);

-- ── 1. What was bought, in the words it was bought in ────────────────────────
-- purchase_qty of bought_unit: 1 carton, 2 bags, 25 kg. pack_levels says what one holds, from
-- the outside in, ending in a measured unit: [{"qty": 4, "unit": "container"}, {"qty": 5, "unit": "l"}].
-- It is empty when the ingredient is bought by weight, volume or the piece. pack_count,
-- qty_per_pack and purchase_unit are still what costing multiplies out, and are kept in step.
ALTER TABLE ingredients
  ADD COLUMN bought_unit text,
  ADD COLUMN pack_levels jsonb NOT NULL DEFAULT '[]';

-- ── 2. What one piece weighs or holds, for this ingredient only ──────────────
ALTER TABLE ingredients
  ADD COLUMN piece_qty  numeric(18,6) CHECK (piece_qty > 0),
  ADD COLUMN piece_unit text,
  ADD CONSTRAINT ingredients_piece_complete CHECK ((piece_qty IS NULL) = (piece_unit IS NULL));

-- ── 3. A weighed yield, as it was weighed ────────────────────────────────────
-- Usable out of original, in one unit: 8 out of 10 kg. Being a proportion, it stays true when
-- the next purchase is a different size. usable_std_qty is the usable part of the current
-- purchase in the standard unit, worked out by the recalculation.
ALTER TABLE ingredients
  ADD COLUMN yield_original_qty numeric(18,6) CHECK (yield_original_qty > 0),
  ADD COLUMN yield_usable_qty   numeric(18,6) CHECK (yield_usable_qty > 0),
  ADD COLUMN yield_unit         text,
  ADD COLUMN usable_std_qty     numeric(18,6),
  ADD CONSTRAINT ingredients_yield_test_complete CHECK (
    (yield_original_qty IS NULL AND yield_usable_qty IS NULL AND yield_unit IS NULL)
    OR (yield_original_qty IS NOT NULL AND yield_usable_qty IS NOT NULL AND yield_unit IS NOT NULL
        AND yield_usable_qty <= yield_original_qty));

-- ── 4. Records already there, described the new way ──────────────────────────
-- The same rules as purchaseFromPacks() in apps/api/src/lib/ingredient-costing.ts. purchase_qty
-- was informational until now; it is set from the quantities the costing has always used.
UPDATE ingredients SET
  bought_unit = CASE
    WHEN custom_unit IS NOT NULL AND (lower(purchase_unit) = lower(custom_unit)
      OR (lower(purchase_unit) = lower(custom_unit_content) AND qty_per_pack = custom_unit_qty)) THEN lower(custom_unit)
    WHEN pack_count = 1 THEN lower(purchase_unit)
    WHEN lower(custom_unit) = 'pack' THEN 'case'
    ELSE 'pack' END,
  purchase_qty = CASE
    WHEN custom_unit IS NOT NULL AND lower(purchase_unit) = lower(custom_unit) THEN pack_count * qty_per_pack
    WHEN custom_unit IS NOT NULL AND lower(purchase_unit) = lower(custom_unit_content) AND qty_per_pack = custom_unit_qty THEN pack_count
    WHEN pack_count = 1 THEN qty_per_pack
    ELSE pack_count END,
  pack_levels = CASE
    WHEN custom_unit IS NOT NULL AND lower(purchase_unit) = lower(custom_unit)
      THEN jsonb_build_array(jsonb_build_object('qty', trim_scale(custom_unit_qty)::text, 'unit', lower(custom_unit_content)))
    WHEN pack_count = 1 AND NOT (custom_unit IS NOT NULL AND lower(purchase_unit) = lower(custom_unit_content) AND qty_per_pack = custom_unit_qty)
      THEN '[]'::jsonb
    ELSE jsonb_build_array(jsonb_build_object('qty', trim_scale(qty_per_pack)::text, 'unit', lower(purchase_unit))) END,
  usable_std_qty = CASE costing_method
    WHEN 'direct_usable' THEN usable_qty
    WHEN 'yield_adjusted' THEN COALESCE(purchased_std_qty * yield_pct / 100, usable_qty)
    END;

-- Categories typed by hand that are one of the set names in other letters.
UPDATE ingredients i SET category = c.name
  FROM unnest(ARRAY['Meat and Poultry', 'Fish and Seafood', 'Vegetables', 'Fruits', 'Grains and Cereals', 'Flour and Baking Ingredients',
    'Dairy and Eggs', 'Oils and Fats', 'Seasonings and Spices', 'Sauces and Condiments', 'Beverages', 'Other']) AS c(name)
 WHERE lower(trim(i.category)) = lower(c.name) AND i.category <> c.name;

-- ── 5. Price history: what changed, and what it did to the unit cost ─────────
-- Entries made before this migration recorded the price alone; their other columns stay empty
-- rather than being filled with a guess.
ALTER TABLE ingredient_prices
  ADD COLUMN purchase_qty           numeric(18,6),
  ADD COLUMN bought_unit            text,
  ADD COLUMN pack_levels            jsonb,
  ADD COLUMN purchased_std_qty      numeric(18,6),
  ADD COLUMN yield_pct              numeric(9,6),
  ADD COLUMN yield_method           text,
  ADD COLUMN unit_cost              numeric(18,6),
  ADD COLUMN standard_unit          text,
  ADD COLUMN previous_price         numeric(18,4),
  ADD COLUMN previous_unit_cost     numeric(18,6),
  ADD COLUMN previous_standard_unit text;
CREATE INDEX ingredient_prices_ingredient ON ingredient_prices (ingredient_id, created_at DESC);
