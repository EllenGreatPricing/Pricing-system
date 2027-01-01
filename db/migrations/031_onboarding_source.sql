-- 031 Onboarding as the source of the costing records (phase 2A). What a client submits, and
-- what the team adds or changes in a client's onboarding, is written onto the business's
-- ingredient, packaging, recipe, direct cost, expense, sales and projection records
-- automatically, and again whenever the onboarding entry changes. Each entry is tied to the one
-- record made from it, so nothing is entered twice and nothing is made twice.

-- ── 1. The tie between an onboarding entry and its record ────────────────────
-- One row per entry of an onboarding list. `signature` is the entry as it was last written
-- onto its record: the entry is written again only when it differs, so a record is never
-- rewritten by a save that did not touch its entry. `notes` says why an entry is not (or not
-- fully) in its module. An entry taken out of onboarding keeps its row, with `removed_at`.
CREATE TABLE IF NOT EXISTS onboarding_sync (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  section      text NOT NULL,
  list         text NOT NULL,
  entry_ref    text NOT NULL,
  item         text NOT NULL DEFAULT '',
  signature    text,
  target_table text,
  target_id    uuid,
  applied      boolean NOT NULL DEFAULT false,
  meta         jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes        jsonb NOT NULL DEFAULT '[]'::jsonb,
  removed_at   timestamptz,
  synced_at    timestamptz NOT NULL DEFAULT now(),
  synced_by    uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  row_version  int NOT NULL DEFAULT 1,
  UNIQUE (business_id, section, list, entry_ref)
);
CREATE INDEX IF NOT EXISTS onboarding_sync_target ON onboarding_sync (target_table, target_id);
SELECT app.add_touch_trigger('onboarding_sync');
SELECT app.enable_tenant_rls('onboarding_sync');
GRANT SELECT, INSERT, UPDATE ON onboarding_sync TO egf_app;

-- ── 2. When a section was last written onto the records ──────────────────────
-- `imported_at` stays as the first time. A section carried over before this migration has
-- `imported_at` and no `synced_at`: its records are taken as they stand and tied to their
-- entries, not rewritten.
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS synced_at timestamptz;

-- ── 3. A projection taken out of onboarding is retired, not erased ───────────
ALTER TABLE projected_expenses ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE projected_figures  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- ── 4. Every version of a section's answers ──────────────────────────────────
-- A row each time a section is submitted, changed by the team, validated, sent back or waived:
-- who did it, when, what the answers were afterwards, and what changed from the version before.
-- Anyone who can open the business can read it, so the team can look back at earlier
-- submissions without the activity log. Rows are never changed.
CREATE TABLE IF NOT EXISTS onboarding_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  section      text NOT NULL,
  action       text NOT NULL,
  actor_type   text NOT NULL,
  actor_id     uuid,
  actor_name   text,
  status       text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  changes      jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  row_version  int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS onboarding_versions_business ON onboarding_versions (business_id, created_at DESC);
SELECT app.enable_tenant_rls('onboarding_versions');
GRANT SELECT, INSERT ON onboarding_versions TO egf_app;
REVOKE UPDATE ON onboarding_versions FROM egf_app;
