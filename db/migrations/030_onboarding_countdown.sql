-- 030 Onboarding countdown and timeline. Each client is given a number of days for onboarding.
-- The countdown begins once, when the client chooses Get Started, and runs against the stored
-- deadline, so it never restarts and does not depend on the client's device. The deadline can
-- be extended by the team, with a reason, and every change is kept.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS onboarding_days int CHECK (onboarding_days BETWEEN 1 AND 365);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS onboarding_started_at timestamptz;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS onboarding_due_at timestamptz;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS onboarding_submitted_at timestamptz;
-- Each change to the deadline: when, who, from, to and why.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS onboarding_deadline_log jsonb NOT NULL DEFAULT '[]'::jsonb;
-- An update from Ellen Great Consulting shown to the client in their portal.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS onboarding_client_note text;
-- The deadline is now the countdown's, worked out from the start. The fixed date added in 029 is not used.
ALTER TABLE businesses DROP COLUMN IF EXISTS info_due_on;
-- A business whose sections are all already with the consultant has completed onboarding.
UPDATE businesses b SET onboarding_submitted_at = s.at
  FROM (SELECT business_id, max(submitted_at) AS at, count(*) FILTER (WHERE status IN ('submitted', 'validated', 'waived')) AS sent FROM submissions GROUP BY business_id) s
 WHERE s.business_id = b.id AND s.sent >= 9 AND b.onboarding_submitted_at IS NULL;
-- The client keeps their link after the deadline and after submitting: it closes when the
-- workspace is activated or a newer link replaces it, not after a set number of days.
UPDATE onboarding_links SET expires_at = GREATEST(expires_at, created_at + interval '365 days') WHERE revoked_at IS NULL AND used_at IS NULL;
