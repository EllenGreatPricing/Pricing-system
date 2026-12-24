-- 025 Client onboarding, phase 2: recipe information, packaging per product and other direct
-- production costs. A recipe in the onboarding form picks its ingredients and packaging from
-- the client's own records, and the pick has to survive the record being renamed.

-- ── 1. The link from a record back to the onboarding entry it came from ──────
-- Each ingredient, packaging item and product a client enters carries an id of its own in the
-- submitted answers. When the entry is carried into the workspace the record keeps that id, so
-- a recipe line that picked the entry finds the record whatever either is called by then.
ALTER TABLE ingredients     ADD COLUMN onboarding_ref text;
ALTER TABLE packaging_items ADD COLUMN onboarding_ref text;
ALTER TABLE recipes         ADD COLUMN onboarding_ref text;

-- ── 2. "Menu and products" is now "Recipe information" ───────────────────────
-- Answers saved under the provisional form (a product, its category, portion size and price)
-- stay with the section, under the names the new form uses.
UPDATE submissions SET section = 'recipes',
       payload = jsonb_build_object('recipes', COALESCE((
         SELECT jsonb_agg(jsonb_build_object('name', p->>'name', 'category', p->>'category', 'portionSize', p->>'portionSize', 'sellingPrice', p->>'currentPrice'))
           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload->'products') = 'array' THEN payload->'products' ELSE '[]'::jsonb END) AS p
       ), '[]'::jsonb))
 WHERE section = 'menu_products';
UPDATE documents SET section = 'recipes' WHERE section = 'menu_products';
