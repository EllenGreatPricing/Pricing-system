-- 007 Hosted PostgreSQL (Supabase and similar). Safe to run anywhere: each step
-- applies only where the thing it guards against exists.

-- 1. Supabase publishes the public schema through its Data API and grants the
--    anon, authenticated and service_role roles access to every table created
--    there. This system is reached only through its own API, as egf_app, so
--    those roles get nothing, now or for tables created by later migrations.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON SCHEMA app FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- 2. Bookkeeping stays owner-only even if row level security is the only guard left.
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;

-- 3. On a hosted database the owner is not a superuser, so it cannot
--    SET ROLE egf_app until it is a member. Owner scripts (seed:superadmin,
--    seed:demo) and a first deployment that connects as the owner need this.
--    Production should still connect as a separate login role in egf_app.
DO $$
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
     AND NOT pg_has_role(current_user, 'egf_app', 'MEMBER') THEN
    EXECUTE format('GRANT egf_app TO %I', current_user);
  END IF;
END $$;
