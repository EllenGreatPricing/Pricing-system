-- Fix list F2: a section that does not apply to a business (no sales history for a
-- start-up, say) is waived by staff with a reason. Activation needs every section
-- validated or waived.
ALTER TABLE submissions DROP CONSTRAINT submissions_status_check;
ALTER TABLE submissions ADD CONSTRAINT submissions_status_check
  CHECK (status IN ('pending', 'submitted', 'correction_requested', 'validated', 'waived'));
ALTER TABLE submissions
  ADD COLUMN waived_reason text,
  ADD COLUMN waived_by     uuid,
  ADD COLUMN waived_at     timestamptz,
  ADD CONSTRAINT submissions_waived_has_reason CHECK (status <> 'waived' OR waived_reason IS NOT NULL);
