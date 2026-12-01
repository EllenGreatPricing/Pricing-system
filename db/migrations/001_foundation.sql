-- 001 Foundation: application role, request-context helpers, RLS migration helper,
-- generic triggers. Run as the database owner (never as egf_app).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'egf_app') THEN
    -- Non-owner role every request runs as (SET LOCAL ROLE egf_app), so
    -- FORCE ROW LEVEL SECURITY always applies. The login role used by the API
    -- must be a member: CREATE ROLE egf_api LOGIN PASSWORD '...' IN ROLE egf_app;
    CREATE ROLE egf_app NOLOGIN;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS app;
GRANT USAGE ON SCHEMA app TO egf_app;
GRANT USAGE ON SCHEMA public TO egf_app;

-- Request context, set with SET LOCAL / set_config(..., true) at the start of
-- every request transaction. NULLIF matters: after a transaction ends a custom
-- setting reads back as '' (not NULL) on the same connection, and ''::uuid fails.
CREATE OR REPLACE FUNCTION app.current_business_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.business_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.ctx_role() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.role', true), '') $$;

CREATE OR REPLACE FUNCTION app.current_actor_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.is_super_admin() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT coalesce(app.ctx_role() = 'super_admin', false) $$;

-- updated_at + optimistic-locking counter.
CREATE OR REPLACE FUNCTION app.touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END $$;

-- Blocks UPDATE/DELETE outright (versions, audit_log).
CREATE OR REPLACE FUNCTION app.block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'egf_app' THEN
    RAISE EXCEPTION '% on % is not allowed: rows are immutable', TG_OP, TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- Migration helper: the one tenant policy, applied identically to every business table.
CREATE OR REPLACE FUNCTION app.enable_tenant_rls(tbl regclass) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format($p$
    CREATE POLICY tenant_isolation ON %s
      USING (business_id = app.current_business_id() OR app.is_super_admin())
      WITH CHECK (business_id = app.current_business_id() OR app.is_super_admin())
  $p$, tbl);
END $$;

-- Standard columns + touch trigger for a business table.
CREATE OR REPLACE FUNCTION app.add_touch_trigger(tbl regclass) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('DROP TRIGGER IF EXISTS touch_row ON %s', tbl);
  EXECUTE format('CREATE TRIGGER touch_row BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION app.touch_row()', tbl);
END $$;
