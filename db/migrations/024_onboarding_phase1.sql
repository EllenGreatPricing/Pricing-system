-- 024 Client onboarding, phase 1: business profile, ingredients, ingredient yield and packaging.
-- The onboarding form's sections are now the ones Ellen Great Consulting specified. What a
-- client enters is carried into the existing business, ingredient and packaging records, so
-- those records gain the columns the form asks about.

-- ── 1. Business profile ──────────────────────────────────────────────────────
-- Filled from the validated "Business profile" section. `country` is an ISO 3166 two-letter
-- code; `currency` (migration 013) stays the costing currency and is set from the same section.
ALTER TABLE businesses
  ADD COLUMN business_type    text,
  ADD COLUMN operating_models text[] NOT NULL DEFAULT '{}',
  ADD COLUMN country          text CHECK (country ~ '^[A-Z]{2}$'),
  ADD COLUMN region           text,
  ADD COLUMN city             text,
  ADD COLUMN address          text;

-- A business created from a website request already said what kind of business it is.
UPDATE businesses b SET business_type = r.business_type
  FROM service_requests r
 WHERE b.source_request_id = r.id AND r.business_type IS NOT NULL AND b.business_type IS NULL;

-- ── 2. Ingredients: yield still to be decided ────────────────────────────────
-- 'needed' = the client said preparation loses part of this ingredient but could not give a
-- usable quantity (or gave one that cannot be used as it stands). The team decides whether to
-- measure it or use an estimate; recording a yield, or saying none is needed, clears it.
ALTER TABLE ingredients ADD COLUMN yield_review text CHECK (yield_review IN ('needed'));

-- ── 3. Packaging: category, and how much one product or batch uses ───────────
ALTER TABLE packaging_items
  ADD COLUMN category  text,
  ADD COLUMN usual_qty numeric(18,6) CHECK (usual_qty > 0),
  ADD COLUMN usual_per text CHECK (usual_per IN ('product', 'batch'));

-- ── 4. The ingredient section has a new name and no supplier list ────────────
-- Answers already saved under the earlier, provisional form stay with the section.
UPDATE submissions SET section = 'ingredients' WHERE section = 'ingredients_suppliers';
UPDATE documents   SET section = 'ingredients' WHERE section = 'ingredients_suppliers';
