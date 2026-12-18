-- 015 Spec 2.3.4, 2.4.3: a consultant's confirmation that a recipe's direct labour is not also
-- in the overhead expenses. Valid only while the fingerprint (the recipe's labour lines and the
-- labour-like overhead expenses it was given against) still matches; see services/labour.ts.
ALTER TABLE recipes
  ADD COLUMN labour_check_by          uuid,
  ADD COLUMN labour_check_at          timestamptz,
  ADD COLUMN labour_check_note        text,
  ADD COLUMN labour_check_fingerprint text;
