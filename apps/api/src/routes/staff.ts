import { z } from 'zod';
import { staffBaseUrl } from '../lib/area';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';
import { route } from '../guard';
import { hashPassword } from '../auth/passwords';
import { audit } from '../lib/audit';
import { randomToken } from '../lib/crypto';
import { paging, parse, rowVersion } from '../lib/validate';
import { patchRow } from '../lib/rows';
import { createPasswordToken } from './auth';
import { sendEmail } from '../lib/notify';
import { conflict, forbidden, notFound } from '../errors';

const SUPER = { auth: 'staff', roles: ['super_admin'] } as const;
const PUBLIC_COLS = `id, email, full_name, role, can_approve_reports, can_assign_consultants,
  can_manage_workspaces, totp_enabled, status, last_login_at, created_at, updated_at, row_version`;

export function staffRoutes(app: FastifyInstance, { mailer, config }: AppDeps) {
  route(app, 'GET', '/v1/staff', SUPER, async (req) => {
    const { limit, offset } = parse(paging, req.query);
    return req.tx(async (q) => {
      const items = (
        await q.query(
          `SELECT ${PUBLIC_COLS}, (SELECT count(*)::int FROM businesses b WHERE b.assigned_consultant_id = staff_accounts.id AND b.workspace_status <> 'archived') AS assigned_businesses
           FROM staff_accounts ORDER BY full_name LIMIT $1 OFFSET $2`, [limit, offset])
      ).rows;
      const total = (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM staff_accounts')).rows[0]!.n;
      return { items, total, limit, offset };
    });
  });

  // Names and roles of active staff, for assignment pickers. No permission flags or security fields.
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
  route(app, 'GET', '/v1/staff/directory', { auth: 'staff' }, async (req) =>
    req.tx(async (q) => ({
      items: (await q.query(`SELECT id, full_name, role FROM staff_accounts WHERE status = 'active' ORDER BY full_name`)).rows,
    })),
  );

  route(app, 'POST', '/v1/staff', SUPER, async (req, reply) => {
    const body = parse(
      z.object({
        email: z.string().email(),
        fullName: z.string().min(1).max(200),
        role: z.enum(['admin', 'consultant']), // a second SuperAdmin is never created
      }),
      req.body,
    );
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
      const url = `${staffBaseUrl(config)}/reset-password?token=${token}&for=staff`;
      const mail = await sendEmail(q, mailer, {
        to: body.email,
        template: 'staff_invite',
        subject: 'Your staff account',
        text: `Set your password: ${url} (valid for 72 hours)`,
      });
      // When no email went out, the SuperAdmin passes the link on by hand.
      return { ...s, emailDelivered: mail.delivered, setPasswordUrl: mail.delivered ? null : url, linkValidHours: 72 };
    });
    return reply.code(201).send(row);
  });

  // A fresh set-password link: for an invitation that expired or never arrived, or a forgotten password.
  route(app, 'POST', '/v1/staff/:id/password-link', SUPER, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT id, email, status, role, last_login_at FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      if (target.status !== 'active') throw conflict('Reactivate this account before sending a link', 'INVALID_TRANSITION');
      // A new SuperAdmin (added by the database owner) is given a first password this way. Once they have
      // signed in, their password is theirs alone: they use "Forgot password", or the recovery procedure.
      if (target.role === 'super_admin' && target.last_login_at) {
        throw forbidden('This SuperAdmin has already signed in. They can use "Forgot password" on the staff sign-in page.');
      }
      const token = await createPasswordToken(q, 'staff', id, 72);
      const url = `${staffBaseUrl(config)}/reset-password?token=${token}&for=staff`;
      const mail = await sendEmail(q, mailer, { to: target.email, template: 'password_reset', subject: 'Set your password', text: `Set your password: ${url} (valid for 72 hours)` });
      await audit(q, { ...req.auditActor(), action: 'staff.password_link', entity: 'staff_accounts', entityId: id, after: { emailDelivered: mail.delivered } });
      return { emailDelivered: mail.delivered, setPasswordUrl: mail.delivered ? null : url, linkValidHours: 72 };
    });
  });

  route(app, 'PATCH', '/v1/staff/:id', SUPER, async (req) => {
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
      if (target.role === 'super_admin' && (body.role || body.email)) {
        throw forbidden('The SuperAdmin role and email cannot be changed through the application');
      }
      const { before, after } = await patchRow(
        q, 'staff_accounts', id, body.rowVersion,
        { email: body.email, full_name: body.fullName, role: body.role },
        ['email', 'full_name', 'role'],
      );
      await audit(q, { ...req.auditActor(), action: 'staff.update', entity: 'staff_accounts', entityId: id, before, after });
      const { password_hash, totp_secret, ...safe } = after;
      return safe;
    });
  });

  route(app, 'POST', '/v1/staff/:id/deactivate', SUPER, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      if (target.role === 'super_admin') throw forbidden('The SuperAdmin cannot be deactivated');
      const row = (await q.query(`UPDATE staff_accounts SET status = 'deactivated' WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id])).rows[0];
      await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [id]);
      // These businesses now have no active consultant; they stay assigned (and flagged) until someone reassigns them.
      const affectedBusinesses = (
        await q.query(`SELECT id, business_name FROM businesses WHERE assigned_consultant_id = $1 AND workspace_status <> 'archived' ORDER BY business_name`, [id])
      ).rows;
      await audit(q, { ...req.auditActor(), action: 'staff.deactivate', entity: 'staff_accounts', entityId: id, after: { ...row, affectedBusinesses: affectedBusinesses.map((b) => b.id) } });
      return { ...row, affectedBusinesses };
    });
  });

  route(app, 'POST', '/v1/staff/:id/reactivate', SUPER, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role, status FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      if (target.status === 'active') throw conflict('This account is already active', 'INVALID_TRANSITION');
      const row = (
        await q.query(`UPDATE staff_accounts SET status = 'active', failed_logins = 0, locked_until = NULL WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id])
      ).rows[0];
      await q.query('SELECT app.login_cleared($1, $2, NULL)', ['staff', id]);
      await audit(q, { ...req.auditActor(), action: 'staff.reactivate', entity: 'staff_accounts', entityId: id, after: row });
      return row;
    });
  });

  // Lost authenticator: clear the second factor so the member enrols again at next sign-in.
  route(app, 'POST', '/v1/staff/:id/reset-2fa', SUPER, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const target = (await q.query('SELECT role FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!target) throw notFound('Staff account');
      if (target.role === 'super_admin') throw forbidden('Use a recovery code or the documented recovery procedure for the SuperAdmin');
      const row = (
        await q.query(`UPDATE staff_accounts SET totp_secret = NULL, totp_enabled = false WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id])
      ).rows[0];
      await q.query('DELETE FROM staff_recovery_codes WHERE staff_id = $1', [id]);
      await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [id]);
      await audit(q, { ...req.auditActor(), action: 'staff.2fa_reset', entity: 'staff_accounts', entityId: id });
      return row;
    });
  });

  route(app, 'PUT', '/v1/staff/:id/permissions', SUPER, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(
      z.object({
        canApproveReports: z.boolean(),
        canAssignConsultants: z.boolean(),
        canManageWorkspaces: z.boolean(),
      }),
      req.body,
    );
    return req.tx(async (q) => {
      const before = (await q.query(`SELECT ${PUBLIC_COLS} FROM staff_accounts WHERE id = $1`, [id])).rows[0];
      if (!before) throw notFound('Staff account');
      if (before.role === 'super_admin') throw forbidden('The SuperAdmin already holds every permission');
      if (before.role === 'consultant' && (body.canAssignConsultants || body.canManageWorkspaces)) {
        throw forbidden('Consultants can only be granted report approval');
      }
      const after = (
        await q.query(
          `UPDATE staff_accounts SET can_approve_reports = $2, can_assign_consultants = $3, can_manage_workspaces = $4
           WHERE id = $1 RETURNING ${PUBLIC_COLS}`,
          [id, body.canApproveReports, body.canAssignConsultants, body.canManageWorkspaces],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), action: 'staff.permissions', entity: 'staff_accounts', entityId: id, before, after });
      return after;
    });
  });
}
