-- 020 Ellen Great holds a SuperAdmin account of its own beside the developer's (owner's
-- decision, 21 Dec 2026), so "at most one active SuperAdmin" (002) is lifted. Everything
-- else stays: through the application role nobody can create, promote, deactivate, re-role
-- or delete a SuperAdmin (app.protect_super_admin); that remains an owner-level operation.
DROP INDEX staff_one_active_super_admin;
