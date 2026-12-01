-- 004 Grants for the application role. No DELETE anywhere: the application
-- soft-deletes, and permanent deletion goes through app.purge_business().

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO egf_app;
REVOKE DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public FROM egf_app;

-- Append-only tables.
REVOKE UPDATE ON audit_log, versions, analyses, ingredient_prices FROM egf_app;

-- Recipe lines and direct cost items are replaced wholesale when a recipe is
-- edited, so they are the one exception that may be deleted.
GRANT DELETE ON recipe_lines, direct_cost_items TO egf_app;

-- Schema-migration bookkeeping is owner-only.
REVOKE ALL ON schema_migrations FROM egf_app;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO egf_app;
