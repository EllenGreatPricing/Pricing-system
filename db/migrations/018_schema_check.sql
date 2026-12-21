-- 018 Lets the running API see which migrations the database has, so a deploy whose code is
-- ahead of its database fails its health check (and Render keeps the previous version live)
-- instead of serving "Something went wrong" pages. The API's own role cannot read
-- schema_migrations (RLS, 007); this returns the names only, nothing else.
CREATE FUNCTION app.applied_migrations() RETURNS SETOF text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT name FROM schema_migrations
$$;
REVOKE ALL ON FUNCTION app.applied_migrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.applied_migrations() TO egf_app;
