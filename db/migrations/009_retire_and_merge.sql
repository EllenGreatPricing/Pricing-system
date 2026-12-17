-- 009 Fix list: retire, restore and merge (M8, F3, U4), and rejected report content (L14).

-- ── M8: soft-retire with restore (spec 2.1.10, 3.6.2) ───────────────────
-- A retired record stays in the database and in every approved version and released
-- report that already names it. It drops out of lists, new reports, analyses and counts.
ALTER TABLE ingredients ADD COLUMN archived_at timestamptz, ADD COLUMN archived_by uuid;
ALTER TABLE recipes     ADD COLUMN archived_at timestamptz, ADD COLUMN archived_by uuid;
ALTER TABLE expenses    ADD COLUMN archived_at timestamptz, ADD COLUMN archived_by uuid;
ALTER TABLE competitors ADD COLUMN archived_at timestamptz, ADD COLUMN archived_by uuid;

-- U4: where a merged duplicate went, so its history can be followed.
ALTER TABLE ingredients ADD COLUMN merged_into_id uuid REFERENCES ingredients(id);

-- ── M6: an approved rate whose inputs changed afterwards (spec 2.4.6, 2.9.4) ──
-- Set when an expense or a month's revenue inside the rate's period is added, edited,
-- retired or restored. The rate stays in use until staff recalculate and approve again.
ALTER TABLE overhead_rates ADD COLUMN inputs_changed_at timestamptz;
