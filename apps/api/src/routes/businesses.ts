import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';
import { requireStaff, route } from '../guard';
import { audit } from '../lib/audit';
import { randomToken, sha256 } from '../lib/crypto';
import { isoDate, paging, parse, rowVersion, uuid } from '../lib/validate';
import { patchRow } from '../lib/rows';
import { createBusiness } from '../lib/business';
import { createPasswordToken } from './auth';
import { notifyStaff, sendEmail } from '../lib/notify';
import { onboardingInvite } from '../lib/emails';
import { advanceEngagement, effectiveLicenceSql } from '../lib/engagement';
import { sectionsOutstanding } from './onboarding';
import type { Queryable } from '../db/types';
import { AppError, badRequest, conflict, forbidden, notFound } from '../errors';

// The client keeps their link through the deadline and after submitting. It closes when the
// workspace is activated or a newer link replaces it.
const ONBOARDING_LINK_DAYS = 365;
/** L10: an ISO 4217 code the runtime knows, such as NGN or GHS. */
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code such as NGN')
  .refine((c) => KNOWN_CURRENCIES.has(c), 'Unknown currency code')
  .optional();
const BIZ = { param: 'id' };

/**
 * Engagement statuses staff may set by hand, and from where (fix list L2, F7). Everything
 * else follows the workflow. Suspended and Archived are workspace states, shown beside the
 * engagement status, so they are not offered here.
 */
const MANUAL_ENGAGEMENT: Record<string, string[]> = {
  completed: ['ready_for_handover', 'client_workspace_activated'],
  client_workspace_activated: ['completed'], // reopening a completed engagement
};

const licenceBody = z.object({ startsOn: isoDate, expiresOn: isoDate, status: z.enum(['active', 'suspended', 'expired']), note: z.string().max(500).optional() });

async function setLicence(q: Queryable, businessId: string, actorId: string | null | undefined, body: z.infer<typeof licenceBody>) {
  if (body.expiresOn < body.startsOn) throw badRequest('Expiry must be on or after the start date', { expiresOn: 'Before start date' });
  const before = (await q.query('SELECT * FROM licences WHERE business_id = $1 FOR UPDATE', [businessId])).rows[0] ?? null;
  const event = JSON.stringify([{ at: new Date().toISOString(), by: actorId, startsOn: body.startsOn, expiresOn: body.expiresOn, status: body.status, note: body.note ?? null }]);
  const after = before
    ? (await q.query(
        `UPDATE licences SET starts_on = $2, expires_on = $3, status = $4, history = history || $5::jsonb,
           last_reminder_days = CASE WHEN expires_on = $3 THEN last_reminder_days END WHERE business_id = $1 RETURNING *`,
        [businessId, body.startsOn, body.expiresOn, body.status, event])).rows[0]
    : (await q.query(
        `INSERT INTO licences (business_id, starts_on, expires_on, status, history, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING *`,
        [businessId, body.startsOn, body.expiresOn, body.status, event, actorId])).rows[0];
  await q.query('UPDATE businesses SET licence_status = $2 WHERE id = $1', [businessId, body.status]);
  return { before, after };
}

export function businessRoutes(app: FastifyInstance, { mailer, config, storage }: AppDeps) {
  // RLS returns only the businesses this staff member may see.
  route(app, 'GET', '/v1/businesses', { auth: 'staff' }, async (req) => {
    const query = parse(paging.extend({ search: z.string().max(100).optional() }), req.query);
    return req.tx(async (q) => {
      const where = query.search ? `WHERE b.business_name ILIKE $4 OR b.client_name ILIKE $4 OR b.business_code ILIKE $4` : '';
      const params: unknown[] = [query.limit, query.offset, config.APP_TIMEZONE];
      if (query.search) params.push(`%${query.search}%`);
      const items = (
        await q.query(
          `SELECT b.id, b.business_code, b.review_status, b.client_name, b.business_name, b.engagement_status, b.workspace_status, b.currency,
                  ${effectiveLicenceSql('$3')} AS licence_status, l.expires_on AS licence_expires_on,
                  b.assigned_consultant_id, c.full_name AS consultant_name,
                  -- false when the assigned consultant has been deactivated: the business needs reassigning
                  (c.status = 'active') AS consultant_active,
                  b.updated_at, b.row_version
           FROM businesses b LEFT JOIN licences l ON l.business_id = b.id
                LEFT JOIN staff_accounts c ON c.id = b.assigned_consultant_id
           ${where} ORDER BY b.business_name LIMIT $1 OFFSET $2`,
          params,
        )
      ).rows;
      const total = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM businesses b ${where.replaceAll('$4', '$1')}`,
        query.search ? [`%${query.search}%`] : [])).rows[0]!.n;
      return { items, total, limit: query.limit, offset: query.offset };
    });
  });

  route(app, 'POST', '/v1/businesses', { auth: 'staff', roles: ['super_admin', 'admin'], right: 'businesses.manage' }, async (req, reply) => {
    const staff = requireStaff(req);
    const body = parse(
      z.object({
        clientName: z.string().min(1).max(200),
        businessName: z.string().min(1).max(200),
        regNumber: z.string().max(100).optional(),
        contactEmail: z.string().email(),
        contactPhone: z.string().max(50).optional(),
        internalNotes: z.string().max(5000).optional(),
        currency,
      }),
      req.body,
    );
    const row = await req.tx(async (q) => {
      const fallback = (await q.query<{ c: string }>('SELECT default_costing_currency AS c FROM system_settings')).rows[0]!.c;
      // The same creation the automatic path uses after a verified payment (lib/business.ts).
      // Entered by a member of staff, so it needs no further review.
      const b = await createBusiness(q, {
        clientName: body.clientName, businessName: body.businessName, regNumber: body.regNumber, contactEmail: body.contactEmail,
        contactPhone: body.contactPhone, internalNotes: body.internalNotes, currency: body.currency ?? fallback,
        createdBy: staff.id, reviewStatus: 'reviewed',
      });
      if (staff.role === 'admin') {
        await q.query('INSERT INTO business_access (business_id, staff_id, granted_by) VALUES ($1, $2, $2)', [b.id, staff.id]);
      }
      await audit(q, { ...req.auditActor(), businessId: b.id, action: 'business.create', entity: 'businesses', entityId: b.id, after: b });
      await notifyStaff(q, { event: 'client_registered', businessId: b.id, audience: ['super_admin'], exclude: staff.id, payload: { businessName: b.business_name } });
      return b;
    });
    return reply.code(201).send(row);
  });

  route(app, 'GET', '/v1/businesses/:id', { auth: 'staff', business: BIZ }, async (req) =>
    req.tx(async (q) => {
      const b = (
        await q.query(
          `SELECT b.*, ${effectiveLicenceSql('$2')} AS licence_status,
                  c.full_name AS consultant_name, (c.status = 'active') AS consultant_active
           FROM businesses b LEFT JOIN licences l ON l.business_id = b.id
                LEFT JOIN staff_accounts c ON c.id = b.assigned_consultant_id WHERE b.id = $1`,
          [req.businessId, config.APP_TIMEZONE],
        )
      ).rows[0];
      if (!b) throw notFound('Business');
      const licence = (await q.query('SELECT * FROM licences WHERE business_id = $1', [req.businessId])).rows[0] ?? null;
      const client = (await q.query('SELECT id, email, status, last_login_at FROM client_accounts WHERE business_id = $1', [req.businessId])).rows[0] ?? null;
      const admins = (await q.query('SELECT staff_id FROM business_access WHERE business_id = $1', [req.businessId])).rows.map((r) => r.staff_id);
      // Where the business came from: the website request and the payment that created it (task B, section 11).
      const origin = b.source_request_id
        ? (await q.query(
            `SELECT r.id, r.reference, r.source, r.received_at, p.reference AS payment_reference, p.paid_amount::float8 AS paid_amount, p.paid_currency, p.paid_at
             FROM service_requests r LEFT JOIN request_payments p ON p.request_id = r.id AND p.status = 'success' WHERE r.id = $1 LIMIT 1`,
            [b.source_request_id])).rows[0] ?? null
        : null;
      const reviewer = b.reviewed_by ? (await q.query('SELECT full_name FROM staff_accounts WHERE id = $1', [b.reviewed_by])).rows[0]?.full_name ?? null : null;
      return { ...b, licence, clientAccount: client, adminIds: admins, sourceRequest: origin, reviewedByName: reviewer };
    }),
  );

  route(app, 'PATCH', '/v1/businesses/:id', { auth: 'staff', roles: ['super_admin', 'admin'], right: 'businesses.manage', business: BIZ }, async (req) => {
    const body = parse(
      z.object({
        rowVersion,
        clientName: z.string().min(1).max(200).optional(),
        businessName: z.string().min(1).max(200).optional(),
        regNumber: z.string().max(100).nullable().optional(),
        contactEmail: z.string().email().optional(),
        contactPhone: z.string().max(50).nullable().optional(),
        engagementStatus: z.enum(['completed', 'client_workspace_activated']).optional(),
        internalNotes: z.string().max(5000).nullable().optional(),
        currency,
      }),
      req.body,
    );
    return req.tx(async (q) => {
      if (body.engagementStatus) {
        const cur = (await q.query('SELECT engagement_status FROM businesses WHERE id = $1 FOR UPDATE', [req.businessId])).rows[0];
        if (cur && cur.engagement_status !== body.engagementStatus && !MANUAL_ENGAGEMENT[body.engagementStatus]!.includes(cur.engagement_status)) {
          throw conflict(
            body.engagementStatus === 'completed'
              ? 'An engagement can be marked completed once it is ready for handover or the client workspace is activated'
              : 'Only a completed engagement can be reopened',
            'INVALID_TRANSITION');
        }
      }
      const { before, after } = await patchRow(q, 'businesses', req.businessId!, body.rowVersion, {
        client_name: body.clientName, business_name: body.businessName, reg_number: body.regNumber,
        contact_email: body.contactEmail, contact_phone: body.contactPhone,
        engagement_status: body.engagementStatus, internal_notes: body.internalNotes, currency: body.currency,
      }, ['client_name', 'business_name', 'reg_number', 'contact_email', 'contact_phone', 'engagement_status', 'internal_notes', 'currency']);
      if (body.contactEmail && body.contactEmail.toLowerCase() !== String(before.contact_email).toLowerCase()) {
        // The contact email is also the client's sign-in. The old address is told, so a change the
        // client did not ask for is noticed, and the change has its own entry in the log (fix list L3).
        const acct = (await q.query('SELECT id, email FROM client_accounts WHERE business_id = $1', [req.businessId])).rows[0];
        await q.query('UPDATE client_accounts SET email = $2 WHERE business_id = $1', [req.businessId, body.contactEmail]);
        if (acct) {
          const mail = await sendEmail(q, mailer, {
            to: acct.email, template: 'sign_in_email_changed', businessId: req.businessId, subject: `The sign-in email for ${after.business_name} has changed`,
            text: `The email address used to sign in to the ${after.business_name} workspace was changed from ${acct.email} to ${body.contactEmail}. If you did not ask for this, contact your consultant straight away.`,
          });
          await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'client_account.email_change', entity: 'client_accounts', entityId: acct.id,
            before: { email: acct.email }, after: { email: body.contactEmail, oldAddressTold: mail.delivered } });
        }
      }
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'business.update', entity: 'businesses', entityId: req.businessId, before, after });
      return after;
    });
  });

  // Task B, section 9: a business created from a paid request waits for someone to check what
  // the client sent, confirm the costing currency and mark it reviewed.
  route(app, 'POST', '/v1/businesses/:id/review', { auth: 'staff', roles: ['super_admin', 'admin'], right: 'businesses.manage', business: BIZ }, async (req) => {
    const body = parse(z.object({ rowVersion, currency: currency.unwrap() }), req.body);
    return req.tx(async (q) => {
      const { before, after } = await patchRow(q, 'businesses', req.businessId!, body.rowVersion,
        { review_status: 'reviewed', reviewed_at: new Date().toISOString(), reviewed_by: req.auditActor().actorId, currency: body.currency },
        ['review_status', 'reviewed_at', 'reviewed_by', 'currency']);
      if (before.review_status === 'reviewed') throw conflict('This business has already been reviewed', 'INVALID_TRANSITION');
      await audit(q, {
        ...req.auditActor(), businessId: req.businessId, action: 'business.reviewed', entity: 'businesses', entityId: req.businessId,
        before: { review_status: before.review_status, currency: before.currency }, after: { review_status: 'reviewed', currency: after.currency },
      });
      return after;
    });
  });

  route(app, 'PUT', '/v1/businesses/:id/assignment',
    { auth: 'staff', roles: ['super_admin', 'admin'], perm: 'can_assign_consultants', business: BIZ },
    async (req) => {
      const staff = requireStaff(req);
      const body = parse(z.object({ consultantId: uuid.nullable(), adminIds: z.array(uuid).max(20).optional() }), req.body);
      if (body.adminIds && staff.role !== 'super_admin') throw forbidden('Only the Super Admin can choose which Admins follow a business');
      return req.tx(async (q) => {
        if (body.consultantId) {
          const c = (await q.query(`SELECT role, status FROM staff_accounts WHERE id = $1`, [body.consultantId])).rows[0];
          if (!c || c.role !== 'consultant' || c.status !== 'active') throw badRequest('Not an active Operator', { consultantId: 'Not an active Operator' });
        }
        const before = (await q.query('SELECT assigned_consultant_id FROM businesses WHERE id = $1', [req.businessId])).rows[0];
        await q.query('UPDATE businesses SET assigned_consultant_id = $2 WHERE id = $1', [req.businessId, body.consultantId]);
        if (body.adminIds) {
          const admins = (await q.query(`SELECT id FROM staff_accounts WHERE id = ANY($1::uuid[]) AND role = 'admin' AND status = 'active'`, [body.adminIds])).rows;
          if (admins.length !== body.adminIds.length) throw badRequest('Every adminId must be an active Admin', { adminIds: 'invalid' });
          // The list is the full set: an Admin left out loses access to this business.
          await q.query('DELETE FROM business_access WHERE business_id = $1 AND NOT (staff_id = ANY($2::uuid[]))', [req.businessId, body.adminIds]);
          for (const a of body.adminIds) {
            await q.query('INSERT INTO business_access (business_id, staff_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [req.businessId, a, staff.id]);
          }
        }
        if (body.consultantId && body.consultantId !== before.assigned_consultant_id) {
          const name = (await q.query('SELECT business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0]?.business_name;
          await notifyStaff(q, { event: 'client_assigned', businessId: req.businessId!, audience: [{ staffIds: [body.consultantId] }], exclude: staff.id, payload: { businessName: name } });
        }
        const after = { assigned_consultant_id: body.consultantId, adminIds: body.adminIds };
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'business.assign', entity: 'businesses', entityId: req.businessId, before, after });
        return after;
      });
    });

  // ── Onboarding timeframe ─────────────────────────────────────────────
  // The days a client is given for onboarding, the delivery date they are told, and an update
  // shown to them in their portal. The countdown itself starts when the client chooses Get
  // Started. The delivery date is the one given to the client; no internal buffer is kept here.
  const TIMEFRAME = `onboarding_days, onboarding_started_at, onboarding_due_at, onboarding_submitted_at, onboarding_deadline_log, onboarding_client_note,
    delivery_due_on::text AS delivery_due_on`;
  route(app, 'PUT', '/v1/businesses/:id/timeframe', { auth: 'staff', right: 'onboarding.manage', business: BIZ }, async (req) => {
    const body = parse(z.object({
      onboardingDays: z.number().int().min(1).max(365).nullable(), deliveryDueOn: isoDate.nullable(), clientNote: z.string().max(2000).nullable().optional(),
    }), req.body);
    return req.tx(async (q) => {
      const before = (await q.query(`SELECT ${TIMEFRAME} FROM businesses WHERE id = $1 FOR UPDATE`, [req.businessId])).rows[0];
      if (!before) throw notFound('Business');
      // A client who started before any duration was set gets their deadline from the day they started.
      // Once a deadline exists, changing the days does not move it: that is an extension, with a reason.
      const after = (await q.query(
        `UPDATE businesses SET onboarding_days = $2, delivery_due_on = $3, onboarding_client_note = CASE WHEN $5 THEN $4 ELSE onboarding_client_note END,
           onboarding_due_at = CASE WHEN onboarding_due_at IS NULL AND onboarding_started_at IS NOT NULL AND $2::int IS NOT NULL
                                    THEN onboarding_started_at + make_interval(days => $2::int) ELSE onboarding_due_at END
         WHERE id = $1 RETURNING ${TIMEFRAME}`,
        [req.businessId, body.onboardingDays, body.deliveryDueOn, body.clientNote?.trim() || null, body.clientNote !== undefined])).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'business.timeframe', entity: 'businesses', entityId: req.businessId, before, after });
      return after;
    });
  });

  // The deadline is moved, forwards or back, by the team, with the reason. Every change is kept
  // on the business and in the activity log. A client who has not started has no deadline yet.
  route(app, 'POST', '/v1/businesses/:id/onboarding-deadline', { auth: 'staff', right: 'onboarding.manage', business: BIZ }, async (req) => {
    const body = parse(z.object({ dueOn: isoDate, reason: z.string().trim().min(3, 'Give the reason for the change').max(500) }), req.body);
    const staff = requireStaff(req);
    return req.tx(async (q) => {
      const before = (await q.query(`SELECT ${TIMEFRAME} FROM businesses WHERE id = $1 FOR UPDATE`, [req.businessId])).rows[0];
      if (!before) throw notFound('Business');
      if (!before.onboarding_started_at) throw conflict('The client has not started onboarding, so there is no deadline to change. Set the number of days instead.', 'NOT_STARTED');
      // The new deadline falls on the chosen day, at the time of day the countdown began.
      const after = (await q.query(
        `UPDATE businesses SET
           onboarding_due_at = (($2::date + (onboarding_started_at AT TIME ZONE 'UTC')::time) AT TIME ZONE 'UTC'),
           onboarding_deadline_log = onboarding_deadline_log || jsonb_build_object(
             'at', now(), 'by', $3::text, 'byName', (SELECT full_name FROM staff_accounts WHERE id = $3::uuid), 'from', onboarding_due_at,
             'to', (($2::date + (onboarding_started_at AT TIME ZONE 'UTC')::time) AT TIME ZONE 'UTC'), 'reason', $4::text)
         WHERE id = $1 RETURNING ${TIMEFRAME}`,
        [req.businessId, body.dueOn, staff.id, body.reason])).rows[0];
      if (new Date(after.onboarding_due_at).getTime() <= Date.now()) throw badRequest('Choose a day that has not passed', { dueOn: 'In the past' });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'business.onboarding_deadline', entity: 'businesses', entityId: req.businessId,
        before: { onboarding_due_at: before.onboarding_due_at }, after: { onboarding_due_at: after.onboarding_due_at, reason: body.reason } });
      return after;
    });
  });

  // ── Onboarding link ──────────────────────────────────────────────────
  route(app, 'POST', '/v1/businesses/:id/onboarding-link', { auth: 'staff', right: 'onboarding.manage', business: BIZ }, async (req, reply) => {
    const token = randomToken();
    const result = await req.tx(async (q) => {
      const b = (await q.query('SELECT business_name, contact_email, workspace_status, onboarding_days, delivery_due_on::text AS delivery_due_on FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      if (!b) throw notFound('Business');
      if (b.workspace_status !== 'pending') throw conflict('This workspace is already activated; onboarding is closed');
      await q.query('UPDATE onboarding_links SET revoked_at = now() WHERE business_id = $1 AND revoked_at IS NULL AND used_at IS NULL', [req.businessId]);
      const link = (
        await q.query(
          `INSERT INTO onboarding_links (business_id, token_hash, expires_at, created_by)
           VALUES ($1, $2, now() + make_interval(days => $3), $4) RETURNING id, expires_at`,
          [req.businessId, sha256(token), ONBOARDING_LINK_DAYS, req.auditActor().actorId],
        )
      ).rows[0];
      await advanceEngagement(q, req.businessId!, 'onboarding_initiated');
      // Short and branded: <address>/onboard/<this business's own token>.
      const url = `${config.APP_BASE_URL}/onboard/${token}`;
      const mail = await sendEmail(q, mailer, {
        to: b.contact_email, template: 'onboarding_link', ...onboardingInvite(b.business_name, url, { onboardingDays: b.onboarding_days, deliveryDueOn: b.delivery_due_on }),
        businessId: req.businessId, payload: { businessName: b.business_name, expiresAt: link.expires_at },
      });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'onboarding.link', entity: 'onboarding_links', entityId: link.id, after: { emailDelivered: mail.delivered } });
      return { url, expiresAt: link.expires_at, emailDelivered: mail.delivered, sentTo: b.contact_email };
    });
    return reply.code(201).send(result);
  });

  // ── Workspace lifecycle ──────────────────────────────────────────────
  const lifecycle = (
    action: string,
    from: string[],
    to: string,
    access: { roles: ('super_admin' | 'admin')[]; perm?: 'can_manage_workspaces' },
    extra?: (q: import('../db/types').Queryable, b: any, req: import('fastify').FastifyRequest) => Promise<Record<string, unknown> | void>,
  ) =>
    route(app, 'POST', `/v1/businesses/:id/${action}`, { auth: 'staff', business: BIZ, ...access }, async (req) =>
      req.tx(async (q) => {
        const b = (await q.query('SELECT * FROM businesses WHERE id = $1 FOR UPDATE', [req.businessId])).rows[0];
        if (!b) throw notFound('Business');
        if (!from.includes(b.workspace_status)) {
          throw conflict(`Cannot ${action} a workspace that is ${b.workspace_status}`, 'INVALID_TRANSITION');
        }
        const more = extra ? await extra(q, b, req) : undefined;
        const after = (
          await q.query(
            `UPDATE businesses SET workspace_status = $2, archived_at = CASE WHEN $2 = 'archived' THEN now() ELSE NULL END
             WHERE id = $1 RETURNING *`,
            [req.businessId, to],
          )
        ).rows[0];
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: `workspace.${action}`, entity: 'businesses', entityId: req.businessId, before: { workspace_status: b.workspace_status }, after: { workspace_status: to } });
        return { ...after, ...(more ?? {}) };
      }),
    );

  const manage = { roles: ['super_admin', 'admin'] as ('super_admin' | 'admin')[], perm: 'can_manage_workspaces' as const };
  lifecycle('activate', ['pending'], 'active', manage, async (q, b, req) => {
    // Every section of the form, started or not, must be validated or waived (fix list F2).
    const open = await sectionsOutstanding(q, b.id);
    if (open.length) {
      throw new AppError(409, 'ONBOARDING_INCOMPLETE',
        `Every onboarding section must be validated or marked not applicable before activation. Still open: ${open.map((s) => s.title).join(', ')}`,
        // Audit: the section codes go in details, not fields, so the screen shows the titles only.
        undefined, { sections: Object.fromEntries(open.map((s) => [s.section, s.status])) });
    }
    // Without a licence the client would land in a read-only workspace with no explanation
    // (fix list F4), so activation needs one: already set, or given here by the SuperAdmin.
    const body = parse(z.object({ licence: z.object({ startsOn: isoDate, expiresOn: isoDate }).optional() }), req.body ?? {});
    const existing = (await q.query('SELECT id FROM licences WHERE business_id = $1', [b.id])).rows[0];
    if (body.licence) {
      if (requireStaff(req).role !== 'super_admin') throw forbidden('Only the SuperAdmin can set the licence. Ask the SuperAdmin to set it, then activate.');
      const { before, after } = await setLicence(q, b.id, req.auditActor().actorId, { ...body.licence, status: 'active', note: 'Set at activation' });
      await audit(q, { ...req.auditActor(), businessId: b.id, action: 'licence.set', entity: 'licences', entityId: after.id, before, after });
    } else if (!existing) {
      throw conflict(
        requireStaff(req).role === 'super_admin'
          ? 'Set the licence start and end dates to activate: without a licence the client could only read.'
          : 'This business has no licence yet, so the client could only read. Ask the SuperAdmin to set the licence, then activate.',
        'LICENCE_REQUIRED');
    }
    await q.query('UPDATE onboarding_links SET used_at = now() WHERE business_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [b.id]);
    const client = (await q.query('SELECT id, email FROM client_accounts WHERE business_id = $1', [b.id])).rows[0];
    await advanceEngagement(q, b.id, 'client_workspace_activated');
    await notifyStaff(q, { event: 'workspace_activated', businessId: b.id, audience: ['team'], exclude: req.auditActor().actorId, payload: { businessName: b.business_name } });
    if (!client) return;
    const token = await createPasswordToken(q, 'client', client.id, 24 * 7);
    const url = `${config.APP_BASE_URL}/reset-password?token=${token}`;
    const mail = await sendEmail(q, mailer, {
      to: client.email, template: 'workspace_activated', subject: 'Your workspace is ready',
      text: `Set your password to sign in: ${url} (valid for 7 days)`, businessId: b.id,
    });
    // When no email went out, whoever activated passes the link to the client by hand.
    return { emailDelivered: mail.delivered, setPasswordUrl: mail.delivered ? null : url, sentTo: client.email, linkValidDays: 7 };
  });
  lifecycle('suspend', ['active'], 'suspended', manage);
  lifecycle('reactivate', ['suspended'], 'active', manage);
  // Matrix: archive/restore/permanent delete are SuperAdmin only.
  lifecycle('archive', ['active', 'suspended', 'pending'], 'archived', { roles: ['super_admin'] });
  lifecycle('restore', ['archived'], 'suspended', { roles: ['super_admin'] });

  route(app, 'DELETE', '/v1/businesses/:id', { auth: 'staff', roles: ['super_admin'], business: BIZ }, async (req, reply) => {
    const body = parse(z.object({ confirmBusinessName: z.string() }), req.body);
    await req.tx(async (q) => {
      const b = (await q.query('SELECT business_name, workspace_status FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      if (!b) throw notFound('Business');
      if (b.workspace_status !== 'archived') throw conflict('Archive the workspace before deleting it permanently', 'NOT_ARCHIVED');
      if (body.confirmBusinessName !== b.business_name) throw badRequest('Type the business name exactly to confirm', { confirmBusinessName: 'Does not match' });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'business.purge', entity: 'businesses', entityId: req.businessId, before: b });
      await q.query('SELECT app.purge_business($1)', [req.businessId]);
    });
    // Rows are gone; now the tenant's documents and export files. Done after commit so a
    // failed purge never leaves records pointing at deleted files.
    await storage.deletePrefix(`businesses/${req.businessId}`);
    return reply.code(204).send();
  });

  // ── Client account access (spec 1.10: activation and deactivation) ───
  for (const action of ['disable', 'enable'] as const) {
    route(app, 'POST', `/v1/businesses/:id/client-account/${action}`,
      { auth: 'staff', roles: ['super_admin', 'admin'], perm: 'can_manage_workspaces', business: BIZ },
      async (req) =>
        req.tx(async (q) => {
          const c = (await q.query('SELECT id, status, password_hash IS NOT NULL AS has_password FROM client_accounts WHERE business_id = $1 FOR UPDATE', [req.businessId])).rows[0];
          if (!c) throw notFound('Client account');
          const to = action === 'disable' ? 'disabled' : c.has_password ? 'active' : 'invited';
          if (action === 'disable' ? c.status === 'disabled' : c.status !== 'disabled') {
            throw conflict(`The client account is already ${c.status}`, 'INVALID_TRANSITION');
          }
          const after = (await q.query('UPDATE client_accounts SET status = $2, failed_logins = 0, locked_until = NULL WHERE id = $1 RETURNING id, email, status, last_login_at', [c.id, to])).rows[0];
          await q.query('SELECT app.login_cleared($1, $2, NULL)', ['client', c.id]);
          // Records are kept; only access changes. Open sessions end now.
          if (action === 'disable') await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [c.id]);
          await audit(q, { ...req.auditActor(), businessId: req.businessId, action: `client_account.${action}`, entity: 'client_accounts', entityId: c.id, before: { status: c.status }, after: { status: to } });
          return after;
        }));
  }

  // A fresh set-password link for the client: the activation link expired, never arrived, or the password is forgotten.
  route(app, 'POST', '/v1/businesses/:id/client-account/password-link',
    { auth: 'staff', roles: ['super_admin', 'admin'], perm: 'can_manage_workspaces', business: BIZ },
    async (req) =>
      req.tx(async (q) => {
        const c = (await q.query('SELECT id, email, status FROM client_accounts WHERE business_id = $1', [req.businessId])).rows[0];
        if (!c) throw notFound('Client account');
        if (c.status === 'disabled') throw conflict('Enable the client account before sending a link', 'INVALID_TRANSITION');
        const b = (await q.query('SELECT workspace_status FROM businesses WHERE id = $1', [req.businessId])).rows[0];
        if (b.workspace_status === 'pending') throw conflict('The client signs in after the workspace is activated', 'INVALID_TRANSITION');
        const token = await createPasswordToken(q, 'client', c.id, 24 * 7);
        const url = `${config.APP_BASE_URL}/reset-password?token=${token}`;
        const mail = await sendEmail(q, mailer, { to: c.email, template: 'password_reset', subject: 'Set your password', text: `Set your password to sign in: ${url} (valid for 7 days)`, businessId: req.businessId });
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'client_account.password_link', entity: 'client_accounts', entityId: c.id, after: { emailDelivered: mail.delivered } });
        return { emailDelivered: mail.delivered, setPasswordUrl: mail.delivered ? null : url, sentTo: c.email, linkValidDays: 7 };
      }));

  // ── Licence (SuperAdmin) ─────────────────────────────────────────────
  route(app, 'PUT', '/v1/businesses/:id/licence', { auth: 'staff', roles: ['super_admin'], business: BIZ }, async (req) => {
    const body = parse(licenceBody, req.body);
    return req.tx(async (q) => {
      const { before, after } = await setLicence(q, req.businessId!, req.auditActor().actorId, body);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'licence.set', entity: 'licences', entityId: after.id, before, after });
      return after;
    });
  });
}

