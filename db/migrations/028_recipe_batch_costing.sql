-- 028 Food costing and pricing engine, part 2: recipe and batch costing.
-- Reworks the existing recipes in place. Every recipe keeps its lines, quantities, output,
-- costs, prices and approved versions; nothing here changes a calculated figure.

-- FORCE ROW LEVEL SECURITY also binds a non-superuser owner; the fills below need to see every row.
SELECT set_config('app.role', 'super_admin', true);

-- ── 1. Batch, production output and what is sold are three different things ──
-- batch_size of batch_unit   the batch the recipe is written for: 10 kg of rice, 1 pot
-- expected_output            what that batch produces, in production_unit: 20 kg
-- expected_saleable_output   what can be sold of it, in output_unit: 38 portions
-- portion_qty of portion_unit is the standard portion as a measure (500 g); portion_size stays
-- as the words it was given in. production_batch_size is the batch now being planned, in
-- batch_unit; it scales quantities and batch cost, never the recipe or its cost per unit.
ALTER TABLE recipes
  ADD COLUMN IF NOT EXISTS batch_unit            text,
  ADD COLUMN IF NOT EXISTS production_unit       text NOT NULL DEFAULT 'portion',
  ADD COLUMN IF NOT EXISTS portion_qty           numeric(18,6) CHECK (portion_qty > 0),
  ADD COLUMN IF NOT EXISTS portion_unit          text,
  ADD COLUMN IF NOT EXISTS production_batch_size numeric(18,6) CHECK (production_batch_size > 0),
  DROP CONSTRAINT IF EXISTS recipes_portion_complete,
  ADD CONSTRAINT recipes_portion_complete CHECK ((portion_qty IS NULL) = (portion_unit IS NULL));

-- Lines keep the order the consultant entered them in. Older ones have none and stay by name.
ALTER TABLE recipe_lines ADD COLUMN IF NOT EXISTS position int;

-- ── 2. Recipes already there, described the new way ──────────────────────────
-- Not an edit by anyone: "last updated" and the version a person last read are left alone.
ALTER TABLE recipes DISABLE TRIGGER touch_row;
-- Until now one unit covered both outputs.
UPDATE recipes SET production_unit = output_unit;
-- Scaling has always worked from the output, so that is the batch size of a recipe that never
-- gave one. A size that was typed in keeps its number; its unit was never asked for.
UPDATE recipes SET batch_size = expected_output, batch_unit = output_unit WHERE batch_size IS NULL;
-- "500 g", "500g of rice", "0.5 kg": a portion size that opens with a weight or a volume.
UPDATE recipes r SET portion_qty = m.p[1]::numeric, portion_unit = lower(m.p[2])
  FROM (SELECT id, regexp_match(portion_size, '^\s*(\d{1,9}(?:\.\d{1,6})?)\s*(kg|g|ml|cl|l)\y', 'i') AS p FROM recipes) m
 WHERE m.id = r.id AND r.portion_qty IS NULL AND m.p IS NOT NULL AND m.p[1]::numeric > 0;
-- The set categories in their own spelling. Anything else is kept as it was written.
UPDATE recipes r SET category = c.name
  FROM unnest(ARRAY['Main Meals', 'Rice Dishes', 'Soups and Stews', 'Pasta and Noodles', 'Snacks and Small Chops', 'Pastries and Baked Products',
    'Sandwiches and Wraps', 'Pizza', 'Burgers', 'Beverages', 'Desserts', 'Other']) AS c(name)
 WHERE lower(trim(r.category)) = lower(c.name) AND r.category <> c.name;
ALTER TABLE recipes ENABLE TRIGGER touch_row;
