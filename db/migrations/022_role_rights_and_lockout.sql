-- 022 Two changes asked for by the owner on 23 Dec 2026.

-- ── 1. Rights per role, set by the Super Admin ───────────────────────────────
-- What the Admin, Operator and Client roles may do is no longer fixed in code: the Super Admin
-- switches each right on or off from the dashboard. A row here overrides the default held in
-- the API (apps/api/src/lib/rights.ts); no row means the default applies, so a right added
-- later needs no migration. Everyone may read the table (the API checks it on every request);
-- only a Super Admin can write to it, and that rule is enforced here, not only in the API.
CREATE TABLE role_rights (
  role       text NOT NULL CHECK (role IN ('admin', 'consultant', 'client')),
  right_key  text NOT NULL CHECK (right_key ~ '^[a-z_.]{3,64}$'),
  allowed    boolean NOT NULL,
  updated_by uuid REFERENCES staff_accounts(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role, right_key)
);
ALTER TABLE role_rights ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_rights FORCE ROW LEVEL SECURITY;
CREATE POLICY role_rights_read ON role_rights FOR SELECT USING (true);
CREATE POLICY role_rights_insert ON role_rights FOR INSERT WITH CHECK (app.is_super_admin());
CREATE POLICY role_rights_update ON role_rights FOR UPDATE USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
REVOKE ALL ON role_rights FROM egf_app;
GRANT SELECT, INSERT, UPDATE ON role_rights TO egf_app;

-- ── 2. Sign-in lock that grows with repeated failures ────────────────────────
-- Until now five wrong attempts locked an address out of an account for a fixed 15 minutes,
-- every time. Now each further lock lasts twice as long as the one before (15 min, 30 min,
-- 1 h, 2 h ... up to 24 h). A successful sign-in or a password reset clears the history
-- (app.login_cleared), and so does a day without a failure.
ALTER TABLE login_throttle ADD COLUMN locks int NOT NULL DEFAULT 0;
CREATE INDEX login_throttle_updated ON login_throttle (updated_at);

DROP FUNCTION app.login_failed(text, uuid, text, int, int);
CREATE FUNCTION app.login_failed(p_type text, p_id uuid, p_ip text, p_max int, p_minutes int)
  RETURNS TABLE (locked_until timestamptz, attempts_left int, locks int)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE
  t login_throttle%ROWTYPE;
  n int;
  k int;
  until timestamptz;
BEGIN
  -- Rows nobody has touched for a month are of no further use.
  DELETE FROM login_throttle x WHERE x.updated_at < now() - interval '30 days';
  INSERT INTO login_throttle (account_type, account_id, ip, failed) VALUES (p_type, p_id, p_ip, 0)
    ON CONFLICT (account_type, account_id, ip) DO NOTHING;
  SELECT * INTO t FROM login_throttle x
    WHERE x.account_type = p_type AND x.account_id = p_id AND x.ip = p_ip FOR UPDATE;
  n := t.failed;
  k := t.locks;
  -- A run of failures goes stale after an hour; the lock history after a day.
  IF t.updated_at < now() - interval '1 hour' THEN n := 0; END IF;
  IF t.updated_at < now() - interval '24 hours' THEN k := 0; END IF;
  n := n + 1;
  IF n >= p_max THEN
    until := now() + least(make_interval(mins => p_minutes) * power(2, least(k, 10)), interval '24 hours');
    k := k + 1;
    n := 0;
  END IF;
  UPDATE login_throttle x SET failed = n, locks = k, locked_until = until, updated_at = now()
    WHERE x.account_type = p_type AND x.account_id = p_id AND x.ip = p_ip;
  RETURN QUERY SELECT until, CASE WHEN until IS NULL THEN p_max - n ELSE 0 END, k;
END $$;
REVOKE ALL ON FUNCTION app.login_failed(text, uuid, text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.login_failed(text, uuid, text, int, int) TO egf_app;
