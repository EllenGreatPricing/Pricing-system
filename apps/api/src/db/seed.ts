import type { Database } from './types';
import { hashPassword } from '../auth/passwords';

/**
 * Creates a SuperAdmin. Runs as the database owner, because the application role is
 * blocked from creating a SuperAdmin by trigger. More than one may be active (020).
 */
export async function seedSuperAdmin(db: Database, email: string, fullName: string, password: string) {
  const hash = await hashPassword(password);
  return db.transaction(async (q) => {
    const existing = (await q.query(`SELECT id FROM staff_accounts WHERE lower(email) = lower($1)`, [email])).rows[0];
    if (existing) throw new Error('A staff account with this email already exists');
    return (
      await q.query(
        `INSERT INTO staff_accounts (email, full_name, password_hash, role, can_approve_reports, can_assign_consultants, can_manage_workspaces)
         VALUES ($1, $2, $3, 'super_admin', true, true, true) RETURNING id, email`,
        [email, fullName, hash],
      )
    ).rows[0] as { id: string; email: string };
  });
}
