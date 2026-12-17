-- 008 Fix list, blockers (H1, H6).

-- ── H6: pack and custom units (spec 2.1.3) ──────────────────────────────
-- An ingredient may define one unit of its own: a pack such as a tin, bag, carton,
-- bottle or sachet. One of it holds custom_unit_qty of custom_unit_content, which is
-- a built-in unit (1 carton = 20 l, 1 tin = 400 g, 1 tin = 1 pc). The purchase and any
-- recipe line for that ingredient may then be entered in that unit.
ALTER TABLE ingredients
  ADD COLUMN custom_unit         text,
  ADD COLUMN custom_unit_qty     numeric(18,6) CHECK (custom_unit_qty > 0),
  ADD COLUMN custom_unit_content text,
  ADD CONSTRAINT ingredients_custom_unit_complete CHECK (
    (custom_unit IS NULL AND custom_unit_qty IS NULL AND custom_unit_content IS NULL)
    OR (custom_unit IS NOT NULL AND custom_unit_qty IS NOT NULL AND custom_unit_content IS NOT NULL));

-- ── H1: what happened to each message ───────────────────────────────────
-- 'skipped' = email is switched off, so the link was shown on screen instead.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_status_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
  CHECK (status IN ('queued', 'sent', 'failed', 'skipped'));

-- ── L7: exports as one JSON file or one CSV file per table ──────────────
ALTER TABLE export_jobs
  ADD COLUMN format text NOT NULL DEFAULT 'json' CHECK (format IN ('json', 'csv')),
  ADD COLUMN files  jsonb;
