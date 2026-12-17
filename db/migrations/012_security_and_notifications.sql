-- Fix list phase 5: security and operations.

-- M9: in-app notifications for staff, and licence expiry reminders.
ALTER TABLE notifications ADD COLUMN read_at timestamptz;
CREATE INDEX notifications_staff_inbox ON notifications (recipient_id, created_at DESC) WHERE recipient_type = 'staff';
DROP POLICY tenant_isolation ON notifications;
CREATE POLICY tenant_isolation ON notifications
  USING (business_id = app.current_business_id() OR app.is_super_admin()
         -- a staff member's own inbox, across the businesses they work on
         OR (recipient_type = 'staff' AND recipient_id = app.current_actor_id())
         OR (business_id IS NULL AND app.ctx_role() IN ('admin', 'consultant', 'system', 'anonymous')))
  WITH CHECK (business_id IS NULL OR business_id = app.current_business_id() OR app.is_super_admin()
              OR (recipient_type = 'staff' AND recipient_id = app.current_actor_id()));
-- The reminder already sent for this licence, as days before expiry (30, 14, 7 or 1). Cleared when the licence is set again.
ALTER TABLE licences ADD COLUMN last_reminder_days int;

-- L4: failed sign-ins are counted per account and address together, so someone who only
-- knows an email address cannot lock its owner out from elsewhere. Reached only through
-- the functions below; the application role has no access to the table itself.
CREATE TABLE login_throttle (
  account_type text NOT NULL CHECK (account_type IN ('staff', 'client')),
  account_id   uuid NOT NULL,
  ip           text NOT NULL,
  failed       int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_type, account_id, ip)
);
ALTER TABLE login_throttle ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON login_throttle FROM egf_app;

CREATE FUNCTION app.login_locked_until(p_type text, p_id uuid, p_ip text) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT locked_until FROM login_throttle
  WHERE account_type = p_type AND account_id = p_id AND ip = p_ip AND locked_until > now()
$$;

CREATE FUNCTION app.login_failed(p_type text, p_id uuid, p_ip text, p_max int, p_minutes int) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, app AS $$
  INSERT INTO login_throttle AS t (account_type, account_id, ip, failed, locked_until)
  VALUES (p_type, p_id, p_ip, 1, CASE WHEN p_max <= 1 THEN now() + make_interval(mins => p_minutes) END)
  ON CONFLICT (account_type, account_id, ip) DO UPDATE SET
    -- a run of failures older than the lock window starts again from one
    failed = CASE WHEN t.updated_at < now() - make_interval(mins => p_minutes) THEN 1 ELSE t.failed + 1 END,
    locked_until = CASE WHEN (CASE WHEN t.updated_at < now() - make_interval(mins => p_minutes) THEN 1 ELSE t.failed + 1 END) >= p_max
                        THEN now() + make_interval(mins => p_minutes) END,
    updated_at = now()
$$;

-- With no address: clears every address for the account (password reset, reactivation).
CREATE FUNCTION app.login_cleared(p_type text, p_id uuid, p_ip text DEFAULT NULL) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, app AS $$
  DELETE FROM login_throttle WHERE account_type = p_type AND account_id = p_id AND (p_ip IS NULL OR ip = p_ip)
$$;
GRANT EXECUTE ON FUNCTION app.login_locked_until(text, uuid, text), app.login_failed(text, uuid, text, int, int), app.login_cleared(text, uuid, text) TO egf_app;

-- L7: the analyses table was never written. Analyses are computed on request and frozen into report versions.
DROP TABLE analyses;
