import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { ENGINE_VERSION } from '@egf/engine';
import type { AppDeps } from '../app';
import { route } from '../guard';
import { audit } from '../lib/audit';
import { paging, parse, uuid } from '../lib/validate';
import { buildCostingSnapshot } from '../services/snapshot';
import { conflict, notFound } from '../errors';
import type { Queryable } from '../db/types';

const REPORT = { auth: 'staff', business: { param: 'id', entity: 'reports' } } as const;
const APPROVER = { ...REPORT, perm: 'can_approve_reports' } as const;

async function lockReport(q: Queryable, id: string) {
  const r = (await q.query('SELECT * FROM reports WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!r) throw notFound('Report');
  return r;
}

function expectStatus(r: { status: string }, allowed: string[], action: string) {
  if (!allowed.includes(r.status)) throw conflict(`Cannot ${action} a report that is ${r.status}`, 'INVALID_TRANSITION');
}

export function reportRoutes(app: FastifyInstance, { mailer }: AppDeps) {
  route(app, 'POST', '/v1/reports', { auth: 'staff', business: { param: 'businessId', from: 'body' } }, async (req, reply) => {
    const body = parse(
      z.object({
        businessId: uuid,
        type: z.enum(['costing', 'pricing', 'profitability', 'menu_engineering', 'summary']),
        title: z.string().min(1).max(200),
      }),
      req.body,
    );
    const row = await req.tx(async (q) => {
      const r = (
        await q.query(`INSERT INTO reports (business_id, type, title, created_by) VALUES ($1, $2, $3, $4) RETURNING *`, [
          req.businessId, body.type, body.title, req.auditActor().actorId,
        ])
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.create', entity: 'reports', entityId: r.id, after: r });
      return r;
    });
    return reply.code(201).send(row);
  });

  route(app, 'GET', '/v1/businesses/:id/reports', { auth: 'staff', business: { param: 'id' } }, async (req) => {
    const { limit, offset } = parse(paging, req.query);
    return req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT id, type, title, version_no, status, created_by, approved_by, approved_at, released_at, updated_at
           FROM reports WHERE business_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
          [req.businessId, limit, offset],
        )
      ).rows,
    }));
  });

  route(app, 'GET', '/v1/reports/:id', REPORT, async (req) =>
    req.tx(async (q) => {
      const r = (await q.query('SELECT * FROM reports WHERE id = $1', [(req.params as { id: string }).id])).rows[0];
      if (!r) throw notFound('Report');
      return r;
    }),
  );

  // Freeze the figures for review. A rejected report comes back as a new version.
  route(app, 'POST', '/v1/reports/:id/submit', REPORT, async (req) =>
    req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['draft', 'rejected'], 'submit');
      const content = await buildCostingSnapshot(q, req.businessId!);
      const after = (
        await q.query(
          `UPDATE reports SET status = 'review', content = $2, rejection_reason = NULL,
             version_no = CASE WHEN status = 'rejected' THEN version_no + 1 ELSE version_no END
           WHERE id = $1 RETURNING *`,
          [id, JSON.stringify(content)],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.submit', entity: 'reports', entityId: id, before: { status: r.status }, after: { status: 'review', version_no: after.version_no } });
      return after;
    }),
  );

  // Approval writes the immutable snapshot that the report will always point to.
  route(app, 'POST', '/v1/reports/:id/approve', APPROVER, async (req) =>
    req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const actor = req.auditActor().actorId;
      const r = await lockReport(q, id);
      expectStatus(r, ['review'], 'approve');
      const v = (
        await q.query(
          `INSERT INTO versions (business_id, entity, entity_id, version_no, snapshot, engine_version, approved_by)
           VALUES ($1, 'reports', $2, $3, $4, $5, $6) RETURNING id`,
          [req.businessId, id, r.version_no, JSON.stringify(r.content), r.content?.engineVersion ?? ENGINE_VERSION, actor],
        )
      ).rows[0];
      const after = (
        await q.query(
          `UPDATE reports SET status = 'approved', snapshot_version_id = $2, approved_by = $3, reviewed_by = $3, approved_at = now()
           WHERE id = $1 RETURNING *`,
          [id, v.id, actor],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.approve', entity: 'reports', entityId: id, after: { status: 'approved', snapshot_version_id: v.id } });
      return after;
    }),
  );

  route(app, 'POST', '/v1/reports/:id/release', APPROVER, async (req) =>
    req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['approved'], 'release');
      const after = (await q.query(`UPDATE reports SET status = 'released', released_at = now() WHERE id = $1 RETURNING *`, [id])).rows[0];
      await q.query(`UPDATE businesses SET engagement_status = 'report_released' WHERE id = $1`, [req.businessId]);
      const b = (await q.query('SELECT contact_email, business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      await q.query(
        `INSERT INTO notifications (recipient_type, recipient, business_id, template, payload, status, sent_at)
         VALUES ('email', $1, $2, 'report_released', $3, 'sent', now())`,
        [b.contact_email, req.businessId, JSON.stringify({ title: r.title })],
      );
      await mailer.send({ to: b.contact_email, template: 'report_released', subject: `New report: ${r.title}`, text: `A new report, "${r.title}", is ready in your workspace.` });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.release', entity: 'reports', entityId: id });
      return after;
    }),
  );

  route(app, 'POST', '/v1/reports/:id/reject', APPROVER, async (req) => {
    const body = parse(z.object({ reason: z.string().min(1).max(2000) }), req.body);
    return req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['review'], 'reject');
      const after = (
        await q.query(`UPDATE reports SET status = 'rejected', rejection_reason = $2, reviewed_by = $3 WHERE id = $1 RETURNING *`, [id, body.reason, req.auditActor().actorId])
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.reject', entity: 'reports', entityId: id, after: { reason: body.reason } });
      return after;
    });
  });

  route(app, 'GET', '/v1/reports/:id/versions', REPORT, async (req) =>
    req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT id, version_no, engine_version, approved_by, approved_at FROM versions
           WHERE entity = 'reports' AND entity_id = $1 ORDER BY version_no`,
          [(req.params as { id: string }).id],
        )
      ).rows,
    })),
  );

  // ── Client: released reports only (also enforced by a restrictive RLS policy) ──
  route(app, 'GET', '/v1/me/reports', { auth: 'client' }, async (req) =>
    req.tx(async (q) => ({
      items: (
        await q.query(`SELECT id, type, title, version_no, released_at FROM reports WHERE status = 'released' ORDER BY released_at DESC`)
      ).rows,
    })),
  );

  route(app, 'GET', '/v1/me/reports/:id', { auth: 'client' }, async (req) =>
    req.tx(async (q) => {
      const r = (
        await q.query(
          `SELECT r.id, r.type, r.title, r.version_no, r.released_at, v.snapshot AS content, v.engine_version
           FROM reports r JOIN versions v ON v.id = r.snapshot_version_id
           WHERE r.id = $1 AND r.status = 'released'`,
          [(req.params as { id: string }).id],
        )
      ).rows[0];
      if (!r) throw notFound('Report');
      return r;
    }),
  );
}
