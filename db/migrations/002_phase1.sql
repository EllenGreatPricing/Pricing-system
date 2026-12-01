-- 002 Phase 1: identity, tenants, onboarding, documents, audit, versions, reports.

-- ── Staff ────────────────────────────────────────────────────────────────
CREATE TABLE staff_accounts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                  text NOT NULL,
  full_name              text NOT NULL,
  password_hash          text NOT NULL,
  role                   text NOT NULL CHECK (role IN ('super_admin', 'admin', 'consultant')),
  can_approve_reports    boolean NOT NULL DEFAULT false,
  can_assign_consultants boolean NOT NULL DEFAULT false,
  can_manage_workspaces  boolean NOT NULL DEFAULT false,
  totp_secret            text,
  totp_enabled           boolean NOT NULL DEFAULT false,
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
  failed_logins          int NOT NULL DEFAULT 0,
  locked_until           timestamptz,
  last_login_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  row_version            int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX staff_accounts_email_uq ON staff_accounts (lower(email));
-- At most one active SuperAdmin.
CREATE UNIQUE INDEX staff_one_active_super_admin ON staff_accounts ((true))
  WHERE role = 'super_admin' AND status = 'active';
SELECT app.add_touch_trigger('staff_accounts');

-- SuperAdmin protection: through the application role, nobody can create a
-- second SuperAdmin, change the SuperAdmin's role, email or status, or delete it.
-- Recovery is an owner-level runbook operation, not an API call.
CREATE OR REPLACE FUNCTION app.protect_super_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'egf_app' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'super_admin' THEN
      RAISE EXCEPTION 'SuperAdmin accounts cannot be created through the application'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'super_admin' THEN
      RAISE EXCEPTION 'The SuperAdmin account cannot be deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  -- UPDATE
  IF OLD.role = 'super_admin' AND (
       NEW.role IS DISTINCT FROM OLD.role
    OR NEW.status IS DISTINCT FROM OLD.status
    OR lower(NEW.email) IS DISTINCT FROM lower(OLD.email)) THEN
    RAISE EXCEPTION 'The SuperAdmin role, status and email cannot be changed through the application'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.role = 'super_admin' AND OLD.role <> 'super_admin' THEN
    RAISE EXCEPTION 'Promotion to SuperAdmin is not allowed through the application'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_super_admin BEFORE INSERT OR UPDATE OR DELETE ON staff_accounts
  FOR EACH ROW EXECUTE FUNCTION app.protect_super_admin();

-- ── Businesses (the tenant) ─────────────────────────────────────────────
CREATE TABLE businesses (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_name            text NOT NULL,
  business_name          text NOT NULL,
  reg_number             text,
  contact_email          text NOT NULL,
  contact_phone          text,
  -- TODO(spec 1.8): confirm these twelve engagement statuses against the specification.
  engagement_status      text NOT NULL DEFAULT 'enquiry' CHECK (engagement_status IN (
    'enquiry', 'proposal_sent', 'contracted', 'onboarding_sent', 'onboarding_in_progress',
    'submitted', 'under_review', 'correction_requested', 'validated', 'costing_in_progress',
    'report_released', 'completed')),
  workspace_status       text NOT NULL DEFAULT 'pending'
                         CHECK (workspace_status IN ('pending', 'active', 'suspended', 'archived')),
  licence_status         text NOT NULL DEFAULT 'none'
                         CHECK (licence_status IN ('none', 'active', 'suspended', 'expired')),
  assigned_consultant_id uuid REFERENCES staff_accounts(id),
  internal_notes         text,
  archived_at            timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  row_version            int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('businesses');

-- Admins authorised for a business (consultants are assigned via
-- businesses.assigned_consultant_id).
CREATE TABLE business_access (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  staff_id    uuid NOT NULL REFERENCES staff_accounts(id),
  granted_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, staff_id)
);

-- SECURITY DEFINER: evaluated as owner, so it can read businesses/business_access
-- without recursing through their own policies.
CREATE OR REPLACE FUNCTION app.staff_can_access(bid uuid, sid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT EXISTS (SELECT 1 FROM staff_accounts s WHERE s.id = sid AND s.status = 'active' AND (
           s.role = 'super_admin'
        OR EXISTS (SELECT 1 FROM businesses b WHERE b.id = bid AND b.assigned_consultant_id = sid)
        OR (s.role = 'admin' AND EXISTS (SELECT 1 FROM business_access a WHERE a.business_id = bid AND a.staff_id = sid))))
$$;

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON businesses
  USING (id = app.current_business_id() OR app.is_super_admin()
         OR (app.ctx_role() IN ('admin', 'consultant') AND app.staff_can_access(id, app.current_actor_id())))
  WITH CHECK (id = app.current_business_id() OR app.is_super_admin() OR app.ctx_role() = 'admin');

ALTER TABLE business_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_access FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON business_access
  USING (business_id = app.current_business_id() OR app.is_super_admin() OR staff_id = app.current_actor_id())
  WITH CHECK (app.is_super_admin() OR app.ctx_role() = 'admin');

-- Resolve which business an entity belongs to, for the API guard (staff only;
-- the guard then checks assignment and sets app.business_id).
CREATE OR REPLACE FUNCTION app.business_of(entity text, eid uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, app AS $$
DECLARE bid uuid;
BEGIN
  IF entity NOT IN ('submissions', 'documents', 'reports', 'ingredients', 'recipes',
                    'competitors', 'expenses', 'export_jobs', 'pricing', 'sales_summaries') THEN
    RAISE EXCEPTION 'unknown entity %', entity;
  END IF;
  EXECUTE format('SELECT business_id FROM %I WHERE id = $1', entity) INTO bid USING eid;
  RETURN bid;
END $$;

-- ── Client accounts (one per business, spec 1.4) ────────────────────────
CREATE TABLE client_accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
  email         text NOT NULL,
  password_hash text,
  status        text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  row_version   int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX client_accounts_email_uq ON client_accounts (lower(email));
SELECT app.add_touch_trigger('client_accounts');
SELECT app.enable_tenant_rls('client_accounts');

-- Login happens before any tenant context exists.
CREATE OR REPLACE FUNCTION app.auth_find_client(p_email text)
  RETURNS TABLE (id uuid, business_id uuid, password_hash text, status text,
                 failed_logins int, locked_until timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT id, business_id, password_hash, status, failed_logins, locked_until
  FROM client_accounts WHERE lower(email) = lower(p_email)
$$;

CREATE OR REPLACE FUNCTION app.auth_client_by_id(p_id uuid)
  RETURNS TABLE (id uuid, business_id uuid, status text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT id, business_id, status FROM client_accounts WHERE id = p_id
$$;

-- ── Auth tokens (account-level; no business_id) ─────────────────────────
CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type text NOT NULL CHECK (account_type IN ('staff', 'client')),
  account_id   uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE password_reset_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type text NOT NULL CHECK (account_type IN ('staff', 'client')),
  account_id   uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ── Licences (suspend/expire never delete data, spec 1.6) ───────────────
CREATE TABLE licences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
  starts_on   date NOT NULL,
  expires_on  date NOT NULL,
  status      text NOT NULL CHECK (status IN ('active', 'suspended', 'expired')),
  history     jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  row_version int NOT NULL DEFAULT 1,
  CHECK (expires_on >= starts_on)
);
SELECT app.add_touch_trigger('licences');
SELECT app.enable_tenant_rls('licences');

-- ── Onboarding ──────────────────────────────────────────────────────────
CREATE TABLE onboarding_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,  -- only the hash is stored
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  row_version int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('onboarding_links');
SELECT app.enable_tenant_rls('onboarding_links');

CREATE OR REPLACE FUNCTION app.onboarding_resolve(p_token_hash text)
  RETURNS TABLE (link_id uuid, business_id uuid, expires_at timestamptz,
                 used_at timestamptz, revoked_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT id, business_id, expires_at, used_at, revoked_at FROM onboarding_links WHERE token_hash = p_token_hash
$$;

CREATE TABLE submissions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  section           text NOT NULL,
  payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status            text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'submitted', 'correction_requested', 'validated')),
  requested_changes text,
  submitted_at      timestamptz,
  validated_by      uuid,
  validated_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  row_version       int NOT NULL DEFAULT 1,
  UNIQUE (business_id, section)
);
SELECT app.add_touch_trigger('submissions');
SELECT app.enable_tenant_rls('submissions');

CREATE TABLE documents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  storage_key      text NOT NULL UNIQUE,
  filename         text NOT NULL,
  mime             text NOT NULL,
  size             bigint NOT NULL,
  section          text,
  uploaded_by      uuid,
  uploaded_by_type text NOT NULL CHECK (uploaded_by_type IN ('staff', 'client', 'onboarding')),
  deleted_at       timestamptz,  -- soft delete only
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  row_version      int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('documents');
SELECT app.enable_tenant_rls('documents');

-- ── Audit log (append-only) ─────────────────────────────────────────────
CREATE TABLE audit_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at          timestamptz NOT NULL DEFAULT now(),
  actor_type  text NOT NULL CHECK (actor_type IN ('staff', 'client', 'onboarding', 'system', 'anonymous')),
  actor_id    uuid,
  business_id uuid,          -- no FK: audit outlives a purged business
  action      text NOT NULL,
  entity      text,
  entity_id   uuid,
  before      jsonb,
  after       jsonb,
  outcome     text NOT NULL CHECK (outcome IN ('success', 'denied', 'failed')),
  ip          text
);
CREATE INDEX audit_log_business_at ON audit_log (business_id, at DESC);
CREATE INDEX audit_log_actor_at ON audit_log (actor_id, at DESC);
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.block_mutation();
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
-- Anyone in the application may append (including denied-access events with no tenant).
CREATE POLICY audit_insert ON audit_log FOR INSERT WITH CHECK (true);
CREATE POLICY tenant_isolation ON audit_log FOR SELECT USING (
     app.is_super_admin()
  OR actor_id = app.current_actor_id()
  OR (app.ctx_role() = 'admin' AND business_id IS NOT NULL
      AND app.staff_can_access(business_id, app.current_actor_id())));

-- ── Versions (immutable snapshots) ──────────────────────────────────────
CREATE TABLE versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  entity         text NOT NULL,
  entity_id      uuid NOT NULL,
  version_no     int NOT NULL,
  snapshot       jsonb NOT NULL,
  engine_version text NOT NULL,
  approved_by    uuid,
  approved_at    timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity, entity_id, version_no)
);
CREATE TRIGGER versions_immutable BEFORE UPDATE OR DELETE ON versions
  FOR EACH ROW EXECUTE FUNCTION app.block_mutation();
SELECT app.enable_tenant_rls('versions');

-- ── Reports ─────────────────────────────────────────────────────────────
CREATE TABLE reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  type                text NOT NULL CHECK (type IN ('costing', 'pricing', 'profitability', 'menu_engineering', 'summary')),
  title               text NOT NULL,
  version_no          int NOT NULL DEFAULT 1,
  status              text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'review', 'approved', 'released', 'rejected')),
  content             jsonb NOT NULL DEFAULT '{}'::jsonb,
  rejection_reason    text,
  snapshot_version_id uuid REFERENCES versions(id),
  created_by          uuid,
  reviewed_by         uuid,
  approved_by         uuid,
  approved_at         timestamptz,
  released_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  row_version         int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('reports');
SELECT app.enable_tenant_rls('reports');
-- Restrictive: on top of tenant isolation, a client only ever sees released reports.
CREATE POLICY client_released_only ON reports AS RESTRICTIVE
  USING (coalesce(app.ctx_role(), '') <> 'client' OR status = 'released');

-- ── Notifications (never include internal notes) ────────────────────────
CREATE TABLE notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_type text NOT NULL CHECK (recipient_type IN ('staff', 'client', 'email')),
  recipient_id   uuid,
  recipient      text NOT NULL,
  business_id    uuid REFERENCES businesses(id) ON DELETE CASCADE,
  template       text NOT NULL,
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  sent_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications
  USING (business_id = app.current_business_id() OR app.is_super_admin()
         OR (business_id IS NULL AND app.ctx_role() IN ('admin', 'consultant', 'system', 'anonymous')))
  WITH CHECK (business_id IS NULL OR business_id = app.current_business_id() OR app.is_super_admin());

-- ── Export jobs ─────────────────────────────────────────────────────────
CREATE TABLE export_jobs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  requested_by_type text NOT NULL CHECK (requested_by_type IN ('staff', 'client')),
  requested_by      uuid NOT NULL,
  audience          text NOT NULL CHECK (audience IN ('staff', 'client')),
  status            text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  storage_key       text,
  error             text,
  completed_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  row_version       int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('export_jobs');
SELECT app.enable_tenant_rls('export_jobs');

-- Permanent delete (SuperAdmin only, enforced in the API). Runs as owner so the
-- immutability triggers, which only bind egf_app, let the cascade through.
CREATE OR REPLACE FUNCTION app.purge_business(bid uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only the SuperAdmin can permanently delete' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM businesses WHERE id = bid;
END $$;
