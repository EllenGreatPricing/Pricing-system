-- 014 Documents staff upload are internal until a staff member shares them (specs 1.2, 1.5, 3.10).

-- What the client and the onboarding link may see. Their own uploads are always visible to them.
ALTER TABLE documents ADD COLUMN client_visible boolean NOT NULL DEFAULT true;
ALTER TABLE documents ADD COLUMN shared_by uuid;
ALTER TABLE documents ADD COLUMN shared_at timestamptz;

-- Staff uploads made before this change were shown to the client; from now on they start hidden.
-- A consultant shares again any that the client should have.
UPDATE documents SET client_visible = false WHERE uploaded_by_type = 'staff';

-- Restrictive, on top of tenant isolation: the database itself keeps hidden documents from
-- the client and the onboarding link, whatever query a route runs. With no WITH CHECK, the
-- same rule applies to rows they insert, so they cannot add a hidden document either.
CREATE POLICY client_visible_only ON documents AS RESTRICTIVE
  USING (coalesce(app.ctx_role(), '') NOT IN ('client', 'onboarding') OR client_visible);
