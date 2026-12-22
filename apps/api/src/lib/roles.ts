import type { StaffRole } from '../auth/tokens';

/**
 * The names people see for the three internal roles (development task 01). The Operator role
 * is stored as 'consultant', its name before the roles were renamed; only the label changed.
 */
export const ROLE_LABEL: Record<StaffRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  consultant: 'Operator',
};
export const roleLabel = (role: string) => ROLE_LABEL[role as StaffRole] ?? role;
