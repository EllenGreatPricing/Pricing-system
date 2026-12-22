import { z } from 'zod';
import { staffBaseUrl } from '../lib/area';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app';
import { requireStaff, route } from '../guard';
import { hashPassword } from '../auth/passwords';
import { audit } from '../lib/audit';
import { randomToken } from '../lib/crypto';
import { paging, parse, rowVersion } from '../lib/validate';
import { patchRow } from '../lib/rows';
import { createPasswordToken } from './auth';
import { notifyStaff, sendEmail, type Audience, type StaffEvent } from '../lib/notify';
import { roleLabel } from '../lib/roles';
import type { Queryable } from '../db/types';
import { conflict, forbidden, notFound } from '../errors';

const SUPER = { auth: 'staff', roles: ['super_admin'] } as const;
/**
 * Development task 01: the Super Admin manages every internal account. An Admin manages
 * Operator accounts only, and only while the Super Admin has granted "manage operators".
 * The guard checks the flag; each handler then checks the account being touched
 * (operatorOnly), and migration 021 enforces the same rule in the database.
 */
const MANAGE = { auth: 'staff', roles: ['super_admin', 'admin'], perm: 'can_manage_operators' } as const;
const PUBLIC_COLS = `id, email, full_name, role, can_approve_reports, can_assign_consultants,
  can_manage_workspaces, can_manage_operators, totp_enabled, status, last_login_at, created_at, updated_at, row_version`;

/** An Admin may touch Operator accounts only. Any other account answers as if it were not there. */
function operatorOnly(req: FastifyRequest, targetRole: string) {
  if (requireStaff(req).role !== 'super_admin' && targetRole !== 'consultant') throw notFound('Staff account');
}

export function staffRoutes(app: FastifyInstance, { mailer, config }: AppDeps) {
  /**
   * Section 6: tells the people who run the team about a change to an internal account.
   * Every Super Admin hears; Admins who manage Operators hear about Operator accounts; the
   * person concerned hears about a change to their own role, permissions or access.
   * Whoever made the change is left out.
   */
  async function announce(
    q: Queryable, req: FastifyRequest, event: StaffEvent,
    target: { id: string; full_name: string; role: string }, summary: string, opts: { tellMember?: boolean } = {},
  ) {
    const audience: Audience[] = ['super_admin'];
    if (target.role === 'consultant') audience.push('operator_managers');
    if (opts.tellMember) audience.push({ staffIds: [target.id] });
    await notifyStaff(q, { event, businessId: null, audience, exclude: req.auditActor().actorId, payload: { staffId: target.id, name: target.full_name, summary } });
  }

  route(app, 'GET', '/v1/staff', MANAGE, async (req) => {
    const { limit, offset } = parse(paging, req.query);
    // An Admin sees the Operator accounts they manage, never Admins or the Super Admin.
    const scope = requireStaff(req).role === 'super_admin' ? '' : `WHERE role = 'consultant'`;
    return req.tx(async (q) => {
      const items = (
        await q.query(
          // The count comes from a function, so it is right even for businesses this Admin cannot open (021).
          `SELECT ${PUBLIC_COLS}, app.assigned_business_count(staff_accounts.id) AS assigned_businesses
           FROM staff_accounts ${scope} ORDER BY full_name LIMIT $1 OFFSET $2`, [limit, offset])
      ).rows;
      const total = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff_accounts ${scope}`)).rows[0]!.n;
      return { items, total, limit, offset };
    });
  });

  // Spec 1.11: shows how the hosting platform forwards the caller's address, so TRUST_PROXY can be
  // set to the right number of hops. Super Admin only; it shows nothing but this request's own addresses.
  route(app, 'GET', '/v1/staff/diagnostics/address', SUPER, async (req) => ({
    recorded: req.ip,
    // Only the hops already trusted, closest first; the full path is socket + xForwardedFor.
    trustedChain: req.ips ?? [req.ip],
    socket: req.socket.remoteAddress ?? null,
    xForwardedFor: req.headers['x-forwarded-for'] ?? null,
    trueClientIp: req.headers['true-client-ip'] ?? null,
    cfConnectingIp: req.headers['cf-connecting-ip'] ?? null,
    xRealIp: req.headers['x-real-ip'] ?? null,
    trustProxy: config.TRUST_PROXY,
  }));
  // Names and roles of active staff, for assignment pickers. No permission flags or security fields.
  route(app, 'GET', '/v1/staff/directory', { auth: 'staff' }, async (req) =>
    req.tx(async (q) => ({
      items: (await q.query(`SELECT id, full_name, role FROM staff_accounts WHERE status = 'active' ORDER BY full_name`)).rows,
    })),
  );

  route(app, 'POST', '/v1/staff', MANAGE, async (req, reply) => {
    const body = parse(
      z.object({
        email: z.string().email(),
        fullName: z.string().min(1).max(200),
        role: z.enum(['admin', 'consultant']), // a Super Admin is never created through the application
      }),
      req.body,
    );
    if (requireStaff(req).role !== 'super_admin' && body.role !== 'consultant') {
      throw forbidden('Admins can create Operator accounts only');
    }
    // Random unusable password until the invitee sets their own via the emailed link.
    const placeholder = await hashPassword(randomToken());
    const row = await req.tx(async (q) => {
      const s = (
        await q.query(
          `INSERT INTO staff_accounts (email, full_name, password_hash, role, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING ${PUBLIC_COLS}`,
          [body.email, body.fullName, placeholder, body.role, req.auditActor().actorId],
        )
      ).rows[0];
      const token = await createPasswordToken(q, 'staff', s.id, 72);
      await audit(q, { ...req.auditActor(), action: 'staff.create', entity: 'staff_accounts', entityId: s.id, after: s });
      await announce(q, req, 'staff_account_created', s, `${s.full_name}, ${roleLabel(s.role)}`);
      const url = `${staffBaseUrl(config)}/reset-password?token=${token}&for=staff`;
      const mail = await sendEmail(q, mailer, {
        to: body.email,
        template: 'staff_invite',
        subject: 'Your Ellen Great account',
        text: `An Ellen Great account has been created for you as ${roleLabel(s.role)}. Set your password: ${url} (valid for 72 hours)`,
      });
      // When no email went out, whoever created the account passes the link on by hand.
      return { ...s, emailDelivered: mail.delivered, setPasswordUrl: mail.delivered ? null : url, linkValidHours: 72 };
    });
    return reply.code(201).send(row);
  });

  // A fresh set-password link: for an invitation that expired or never arrived, or a forgotten password.
  route(app, 'POST', '/v1/staff/:id/password-link', MANAGE, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT id, email, status, role, last_login_at FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      operatorOnly(req, target.role);
      if (target.status !== 'active') throw conflict('Reactivate this account before sending a link', 'INVALID_TRANSITION');
      // A new Super Admin (added by the database owner) is given a first password this way. Once they have
      // signed in, their password is theirs alone: they use "Forgot password", or the recovery procedure.
      if (target.role === 'super_admin' && target.last_login_at) {
        throw forbidden('This Super Admin has already signed in. They can use "Forgot password" on the staff sign-in page.');
      }
      const token = await createPasswordToken(q, 'staff', id, 72);
      const url = `${staffBaseUrl(config)}/reset-password?token=${token}&for=staff`;
      const mail = await sendEmail(q, mailer, { to: target.email, template: 'password_reset', subject: 'Set your Ellen Great password', text: `Set your password: ${url} (valid for 72 hours)` });
      await audit(q, { ...req.auditActor(), action: 'staff.password_link', entity: 'staff_accounts', entityId: id, after: { emailDelivered: mail.delivered } });
      return { emailDelivered: mail.delivered, setPasswordUrl: mail.delivered ? null : url, linkValidHours: 72 };
    });
  });

  route(app, 'PATCH', '/v1/staff/:id', MANAGE, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(
      z.object({
        rowVersion,
        email: z.string().email().optional(),
        fullName: z.string().min(1).max(200).optional(),
        role: z.enum(['admin', 'consultant']).optional(),
      }),
      req.body,
    );
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      operatorOnly(req, target.role);
      if (body.role && body.role !== target.role && requireStaff(req).role !== 'super_admin') {
        throw forbidden('Only the Super Admin can change a role');
      }
      if (target.role === 'super_admin' && (body.role || body.email)) {
        throw forbidden('The Super Admin role and email cannot be changed through the application');
      }
      const { before, after: patched } = await patchRow(
        q, 'staff_accounts', id, body.rowVersion,
        { email: body.email, full_name: body.fullName, role: body.role },
        ['email', 'full_name', 'role'],
      );
      let after = patched;
      const roleChanged = before.role !== after.role;
      if (roleChanged) {
        // Permissions belong to the role they were granted for. They are cleared on a role change,
        // so nothing granted to an Admin comes back unnoticed if the person is made Admin again.
        after = (
          await q.query(
            `UPDATE staff_accounts SET can_approve_reports = false, can_assign_consultants = false,
               can_manage_workspaces = false, can_manage_operators = false WHERE id = $1 RETURNING *`, [id])
        ).rows[0];
        // The new role applies from the next request; ending open sessions makes the screens follow at once.
        await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [id]);
      }
      await audit(q, { ...req.auditActor(), action: roleChanged ? 'staff.role_change' : 'staff.update', entity: 'staff_accounts', entityId: id, before, after });
      if (roleChanged) {
        await announce(q, req, 'staff_role_changed', after, `${after.full_name}: ${roleLabel(before.role)} to ${roleLabel(after.role)}`, { tellMember: true });
      }
      const { password_hash, totp_secret, ...safe } = after;
      return safe;
    });
  });

  route(app, 'POST', '/v1/staff/:id/deactivate', MANAGE, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role, status FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      operatorOnly(req, target.role);
      if (target.role === 'super_admin') throw forbidden('The Super Admin cannot be deactivated');
      if (target.status !== 'active') throw conflict('This account is already deactivated', 'INVALID_TRANSITION');
      const row = (await q.query(`UPDATE staff_accounts SET status = 'deactivated' WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id])).rows[0];
      await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [id]);
      // These businesses now have no active Operator; they stay assigned (and flagged) until someone reassigns them.
      const affectedBusinesses = (
        await q.query(`SELECT id, business_name FROM businesses WHERE assigned_consultant_id = $1 AND workspace_status <> 'archived' ORDER BY business_name`, [id])
      ).rows;
      await audit(q, { ...req.auditActor(), action: 'staff.deactivate', entity: 'staff_accounts', entityId: id, after: { ...row, affectedBusinesses: affectedBusinesses.map((b) => b.id) } });
      // The list holds the businesses this user can open; the number counts every one (021).
      const n = (await q.query<{ n: number }>('SELECT app.assigned_business_count($1) AS n', [id])).rows[0]!.n;
      await announce(q, req, 'staff_deactivated', row, `${row.full_name}, ${roleLabel(row.role)}${n ? `. ${n} business${n === 1 ? '' : 'es'} to reassign` : ''}`);
      return { ...row, affectedBusinesses, affectedCount: n };
    });
  });

  route(app, 'POST', '/v1/staff/:id/reactivate', MANAGE, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role, status FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      operatorOnly(req, target.role);
      if (target.status === 'active') throw conflict('This account is already active', 'INVALID_TRANSITION');
      const row = (
        await q.query(`UPDATE staff_accounts SET status = 'active', failed_logins = 0, locked_until = NULL WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id])
      ).rows[0];
      await q.query('SELECT app.login_cleared($1, $2, NULL)', ['staff', id]);
      await audit(q, { ...req.auditActor(), action: 'staff.reactivate', entity: 'staff_accounts', entityId: id, after: row });
      await announce(q, req, 'staff_reactivated', row, `${row.full_name}, ${roleLabel(row.role)}`, { tellMember: true });
      return row;
    });
  });

  // Lost authenticator: clear the second factor so the member enrols again at next sign-in.
  route(app, 'POST', '/v1/staff/:id/reset-2fa', MANAGE, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      operatorOnly(req, target.role);
      if (target.role === 'super_admin') throw forbidden('Use a recovery code or the documented recovery procedure for the Super Admin');
      const row = (
        await q.query(`UPDATE staff_accounts SET totp_secret = NULL, totp_enabled = false WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id])
      ).rows[0];
      await q.query('DELETE FROM staff_recovery_codes WHERE staff_id = $1', [id]);
      await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [id]);
      await audit(q, { ...req.auditActor(), action: 'staff.2fa_reset', entity: 'staff_accounts', entityId: id });
      return row;
    });
  });

  // Permission flags are the Super Admin's alone to grant or withdraw.
  route(app, 'PUT', '/v1/staff/:id/permissions', SUPER, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(
      z.object({
        canApproveReports: z.boolean(),
        canAssignConsultants: z.boolean(),
        canManageWorkspaces: z.boolean(),
        // Left out by older callers: the current value is kept.
        canManageOperators: z.boolean().optional(),
      }),
      req.body,
    );
    return req.tx(async (q) => {
      const before = (await q.query(`SELECT ${PUBLIC_COLS} FROM staff_accounts WHERE id = $1`, [id])).rows[0];
      if (!before) throw notFound('Staff account');
      if (before.role === 'super_admin') throw forbidden('The Super Admin already holds every permission');
      if (before.role === 'consultant' && (body.canAssignConsultants || body.canManageWorkspaces || body.canManageOperators)) {
        throw forbidden('Operators can only be granted report approval');
      }
      const after = (
        await q.query(
          `UPDATE staff_accounts SET can_approve_reports = $2, can_assign_consultants = $3, can_manage_workspaces = $4,
             can_manage_operators = COALESCE($5, can_manage_operators)
           WHERE id = $1 RETURNING ${PUBLIC_COLS}`,
          [id, body.canApproveReports, body.canAssignConsultants, body.canManageWorkspaces, body.canManageOperators ?? null],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), action: 'staff.permissions', entity: 'staff_accounts', entityId: id, before, after });
      const flags = ['can_approve_reports', 'can_assign_consultants', 'can_manage_workspaces', 'can_manage_operators'] as const;
      if (flags.some((f) => before[f] !== after[f])) {
        await announce(q, req, 'staff_permissions_changed', after, `${after.full_name}, ${roleLabel(after.role)}`, { tellMember: true });
      }
      return after;
    });
  });
}
