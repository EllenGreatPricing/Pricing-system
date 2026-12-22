-- 021 Development task 01 (internal user management): an Admin may create and manage Operator
-- accounts where the Super Admin permits it. "Operator" is the name people see for the role
-- stored as 'consultant'; the stored value and the column names keep their original spelling.
ALTER TABLE staff_accounts ADD COLUMN can_manage_operators boolean NOT NULL DEFAULT false;

-- Until now only the API stopped an Admin or Operator from changing staff accounts. This puts
-- the same rule in the database, so a mistake in a route cannot hand out roles or permissions:
--   * only the Super Admin changes a role or a permission flag;
--   * an Admin holding can_manage_operators may add an Operator and edit, deactivate or
--     reactivate one, and nothing else;
--   * anyone may still update their own row (password, two-step sign-in), but not their own
--     status, role or permissions.
-- Sign-in and password flows run as 'anonymous' or 'system' and are not affected.
CREATE FUNCTION app.protect_staff_privileges() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  manager boolean;
BEGIN
  IF current_user <> 'egf_app' OR app.ctx_role() IS NULL OR app.ctx_role() NOT IN ('admin', 'consultant') THEN
    RETURN NEW;
  END IF;
  manager := app.ctx_role() = 'admin' AND EXISTS (
    SELECT 1 FROM staff_accounts s
    WHERE s.id = app.current_actor_id() AND s.status = 'active' AND s.role = 'admin' AND s.can_manage_operators);

  IF TG_OP = 'INSERT' THEN
    IF NOT manager OR NEW.role <> 'consultant'
       OR NEW.can_approve_reports OR NEW.can_assign_consultants OR NEW.can_manage_workspaces OR NEW.can_manage_operators THEN
      RAISE EXCEPTION 'Only an Operator account, without extra permissions, can be created here'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.can_approve_reports IS DISTINCT FROM OLD.can_approve_reports
     OR NEW.can_assign_consultants IS DISTINCT FROM OLD.can_assign_consultants
     OR NEW.can_manage_workspaces IS DISTINCT FROM OLD.can_manage_workspaces
     OR NEW.can_manage_operators IS DISTINCT FROM OLD.can_manage_operators THEN
    RAISE EXCEPTION 'Only the Super Admin can change a role or a permission'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.id = app.current_actor_id() THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'An account cannot change its own status' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT manager OR OLD.role <> 'consultant' THEN
    RAISE EXCEPTION 'This account cannot be changed by this user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_staff_privileges BEFORE INSERT OR UPDATE ON staff_accounts
  FOR EACH ROW EXECUTE FUNCTION app.protect_staff_privileges();

-- How many live businesses an Operator is assigned to. An Admin who manages Operators is not
-- necessarily authorised for those businesses, so row-level security would hide them and the
-- Team page would say "0" just before the Admin deactivates someone. This gives the number
-- only, never the names, and only to staff.
CREATE FUNCTION app.assigned_business_count(sid uuid) RETURNS int
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT CASE WHEN app.ctx_role() IN ('super_admin', 'admin') THEN (
    SELECT count(*)::int FROM businesses b
    WHERE b.assigned_consultant_id = sid AND b.workspace_status <> 'archived') END
$$;
REVOKE ALL ON FUNCTION app.assigned_business_count(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assigned_business_count(uuid) TO egf_app;

-- Owner's decision, 22 Dec 2026: an Admin sees and manages every business, like the Super Admin;
-- only Operators are limited to the businesses assigned to them. business_access no longer
-- decides what an Admin can open. It now only records which Admins follow a business, that is,
-- who receives its notifications.
CREATE OR REPLACE FUNCTION app.staff_can_access(bid uuid, sid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT EXISTS (SELECT 1 FROM staff_accounts s WHERE s.id = sid AND s.status = 'active' AND (
           s.role IN ('super_admin', 'admin')
        OR EXISTS (SELECT 1 FROM businesses b WHERE b.id = bid AND b.assigned_consultant_id = sid)))
$$;
