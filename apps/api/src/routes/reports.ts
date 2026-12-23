import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ENGINE_VERSION } from '@egf/engine';
import type { AppDeps } from '../app';
import { route } from '../guard';
import { audit } from '../lib/audit';
import { advanceEngagement } from '../lib/engagement';
import { notifyStaff, sendEmail } from '../lib/notify';
import { paging, parse, period, uuid } from '../lib/validate';
import { ANALYSIS_REPORT_TYPES, REPORT_TYPES, buildReportContent } from '../services/snapshot';
import { pdfFilename, type PdfReport } from '../services/report-pdf';
import { renderPdfInWorker } from '../services/pdf-pool';
import { AppError, badRequest, conflict, notFound } from '../errors';
import type { Queryable } from '../db/types';

const REPORT = { auth: 'staff', business: { param: 'id', entity: 'reports' } } as const;
/** Writing a report: a right the Super Admin sets per role (lib/rights.ts). */
const PREPARE = { ...REPORT, right: 'reports.prepare' } as const;
const APPROVER = { ...REPORT, perm: 'can_approve_reports' } as const;

async function lockReport(q: Queryable, id: string) {
  const r = (await q.query('SELECT * FROM reports WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!r) throw notFound('Report');
  return r;
}

function expectStatus(r: { status: string }, allowed: string[], action: string) {
  if (!allowed.includes(r.status)) throw conflict(`Cannot ${action} a report that is ${r.status}`, 'INVALID_TRANSITION');
}

const needsPeriod = (type: string) => (ANALYSIS_REPORT_TYPES as readonly string[]).includes(type);

export function reportRoutes(app: FastifyInstance, { mailer, config }: AppDeps) {
  route(app, 'POST', '/v1/reports', { auth: 'staff', right: 'reports.prepare', business: { param: 'businessId', from: 'body' } }, async (req, reply) => {
    const body = parse(
      z.object({
        businessId: uuid,
        type: z.enum(REPORT_TYPES),
        title: z.string().min(1).max(200),
        // The month a Phase 3 report covers (spec 3.7).
        period: period.nullable().optional(),
        // Consultant observations and recommendations shown to the client (spec 3.7). Never internal notes.
        observations: z.string().max(10000).nullable().optional(),
      }),
      req.body,
    );
    if (needsPeriod(body.type) && !body.period) throw badRequest('Choose the month this report covers', { period: 'Required' });
    const id = randomUUID();
    const row = await req.tx(async (q) => {
      const r = (
        await q.query(
          `INSERT INTO reports (id, series_id, business_id, type, title, period, observations, created_by)
           VALUES ($1, $1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [id, req.businessId, body.type, body.title, body.period ?? null, body.observations ?? null, req.auditActor().actorId],
        )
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
          `SELECT id, series_id, supersedes_id, type, title, period, version_no, status, created_by, approved_by, approved_at, released_at, updated_at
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

  // Title, month and observations can change until the report is submitted for review.
  route(app, 'PATCH', '/v1/reports/:id', PREPARE, async (req) => {
    const body = parse(
      z.object({ title: z.string().min(1).max(200).optional(), period: period.nullable().optional(), observations: z.string().max(10000).nullable().optional() }),
      req.body,
    );
    return req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['draft', 'rejected'], 'edit');
      const next = { title: body.title ?? r.title, period: body.period === undefined ? r.period : body.period, observations: body.observations === undefined ? r.observations : body.observations };
      if (needsPeriod(r.type) && !next.period) throw badRequest('Choose the month this report covers', { period: 'Required' });
      const after = (await q.query('UPDATE reports SET title = $2, period = $3, observations = $4 WHERE id = $1 RETURNING *', [id, next.title, next.period, next.observations])).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.update', entity: 'reports', entityId: id, before: { title: r.title, period: r.period, observations: r.observations }, after: next });
      return after;
    });
  });

  // Freeze the figures for review. A rejected report comes back as a new version.
  route(app, 'POST', '/v1/reports/:id/submit', PREPARE, async (req) =>
    req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['draft', 'rejected'], 'submit');
      const content = await buildReportContent(q, req.businessId!, r);
      if (content.blockers.length) {
        throw new AppError(409, 'REPORT_NOT_READY', 'This report cannot be submitted until every figure in it is calculated', {
          blockers: content.blockers.slice(0, 10).join(' | '),
        });
      }
      const after = (
        await q.query(
          `UPDATE reports SET status = 'review', content = $2, rejection_reason = NULL,
             version_no = CASE WHEN status = 'rejected' THEN version_no + 1 ELSE version_no END
           WHERE id = $1 RETURNING *`,
          [id, JSON.stringify(content)],
        )
      ).rows[0];
      await advanceEngagement(q, req.businessId!, 'internal_review_and_approval');
      await notifyStaff(q, { event: 'report_submitted', businessId: req.businessId!, audience: ['approvers'], exclude: req.auditActor().actorId,
        payload: { reportId: id, title: r.title, versionNo: after.version_no } });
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
      if (r.created_by) {
        await notifyStaff(q, { event: 'report_approved', businessId: req.businessId!, audience: [{ staffIds: [r.created_by] }], exclude: actor,
          payload: { reportId: id, title: r.title, versionNo: r.version_no } });
      }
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
      // Forward only: a later engagement stage (activated, completed) is never pulled back.
      await advanceEngagement(q, req.businessId!, 'ready_for_handover');
      const b = (await q.query('SELECT contact_email, business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      const mail = await sendEmail(q, mailer, {
        to: b.contact_email, template: 'report_released', subject: `New report: ${r.title}`, text: `A new report, "${r.title}", is ready in your workspace.`,
        businessId: req.businessId, payload: { title: r.title, version: r.version_no },
      });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.release', entity: 'reports', entityId: id, after: { emailDelivered: mail.delivered } });
      return { ...after, emailDelivered: mail.delivered, sentTo: b.contact_email };
    }),
  );

  route(app, 'POST', '/v1/reports/:id/reject', APPROVER, async (req) => {
    const body = parse(z.object({ reason: z.string().min(1).max(2000) }), req.body);
    return req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['review'], 'reject');
      // L14: the figures that were reviewed and turned down are kept as their own version,
      // because resubmitting replaces the report's working content.
      await q.query(
        `INSERT INTO versions (business_id, entity, entity_id, version_no, snapshot, engine_version, approved_by)
         VALUES ($1, 'reports_rejected', $2, $3, $4, $5, $6)`,
        [req.businessId, id, r.version_no, JSON.stringify({ reason: body.reason, content: r.content }), r.content?.engineVersion ?? ENGINE_VERSION, req.auditActor().actorId],
      );
      const after = (
        await q.query(`UPDATE reports SET status = 'rejected', rejection_reason = $2, reviewed_by = $3 WHERE id = $1 RETURNING *`, [id, body.reason, req.auditActor().actorId])
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.reject', entity: 'reports', entityId: id, after: { reason: body.reason } });
      return after;
    });
  });

  // An approved or released report never changes. An update is a new version in the same
  // series, started as a draft; the earlier version stays as it was (spec 1.12).
  route(app, 'POST', '/v1/reports/:id/revise', PREPARE, async (req, reply) => {
    const row = await req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const r = await lockReport(q, id);
      expectStatus(r, ['approved', 'released'], 'revise');
      const series = r.series_id ?? r.id;
      const latest = (await q.query('SELECT id, version_no, status FROM reports WHERE series_id = $1 ORDER BY version_no DESC LIMIT 1', [series])).rows[0];
      if (latest.id !== r.id) throw conflict(`Version ${latest.version_no} of this report already exists (${latest.status})`, 'NEWER_VERSION_EXISTS');
      const next = (
        await q.query(
          `INSERT INTO reports (id, series_id, supersedes_id, business_id, type, title, period, observations, version_no, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
          [randomUUID(), series, r.id, req.businessId, r.type, r.title, r.period, r.observations, r.version_no + 1, req.auditActor().actorId],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.revise', entity: 'reports', entityId: next.id, after: { supersedes: r.id, version_no: next.version_no } });
      return next;
    });
    return reply.code(201).send(row);
  });

  // Every version in this report's series, oldest first. Each id opens with GET /v1/reports/:id.
  route(app, 'GET', '/v1/reports/:id/versions', REPORT, async (req) =>
    req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT r.id, r.version_no, r.status, r.approved_by, r.approved_at, r.released_at, r.snapshot_version_id, v.engine_version
           FROM reports r LEFT JOIN versions v ON v.id = r.snapshot_version_id
           WHERE r.series_id = (SELECT series_id FROM reports WHERE id = $1) ORDER BY r.version_no`,
          [(req.params as { id: string }).id],
        )
      ).rows,
    })),
  );

  // Content that was submitted for review and rejected, newest first (L14). Staff only.
  route(app, 'GET', '/v1/reports/:id/rejected-versions', REPORT, async (req) =>
    req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT v.id, v.entity_id AS report_id, v.version_no, v.approved_at AS rejected_at, v.approved_by AS rejected_by,
                  v.snapshot->>'reason' AS reason, v.snapshot->'content' AS content
           FROM versions v
           WHERE v.entity = 'reports_rejected'
             AND v.entity_id IN (SELECT id FROM reports WHERE series_id = (SELECT series_id FROM reports WHERE id = $1))
           ORDER BY v.approved_at DESC`,
          [(req.params as { id: string }).id],
        )
      ).rows,
    })),
  );

  // ── Client: released reports only (also enforced by a restrictive RLS policy) ──
  // Earlier released versions stay listed beside the latest one (spec 1.12).
  route(app, 'GET', '/v1/me/reports', { auth: 'client' }, async (req) =>
    req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT r.id, r.series_id, r.type, r.title, r.period, r.version_no, r.released_at,
                  NOT EXISTS (SELECT 1 FROM reports n WHERE n.series_id = r.series_id AND n.status = 'released' AND n.version_no > r.version_no) AS latest
           FROM reports r WHERE r.status = 'released' ORDER BY r.released_at DESC`,
        )
      ).rows,
    })),
  );

  route(app, 'GET', '/v1/me/reports/:id', { auth: 'client' }, async (req) =>
    req.tx(async (q) => {
      const r = (
        await q.query(
          `SELECT r.id, r.series_id, r.type, r.title, r.period, r.version_no, r.released_at, v.snapshot AS content, v.engine_version
           FROM reports r JOIN versions v ON v.id = r.snapshot_version_id
           WHERE r.id = $1 AND r.status = 'released'`,
          [(req.params as { id: string }).id],
        )
      ).rows[0];
      if (!r) throw notFound('Report');
      // Spec 1.11: report views by the client are part of the audit trail.
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.view', entity: 'reports', entityId: r.id, after: { version_no: r.version_no } });
      return r;
    }),
  );

  // ── PDF (spec 3.7) ───────────────────────────────────────────────────
  // Rendered on the server from the frozen content, so the file shows exactly what was
  // submitted or approved. Each download is in the audit trail (spec 1.11, fix list M12).
  // The file is built before the download is logged, so the log never records a copy that failed to render.
  const sendPdf = async (req: FastifyRequest, reply: FastifyReply, report: PdfReport, audience: 'staff' | 'client') => {
    const pdf = await renderPdfInWorker(report, { timeZone: config.APP_TIMEZONE, audience });
    await req.tx((q) =>
      audit(q, {
        ...req.auditActor(), businessId: req.businessId, action: 'report.download', entity: 'reports', entityId: report.id,
        after: { format: 'pdf', version_no: report.version_no, ...(audience === 'staff' ? { status: report.status } : {}) },
      }),
    );
    const name = pdfFilename(report);
    return reply
      .type('application/pdf')
      .header('content-disposition', `attachment; filename="${name.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`)
      .header('cache-control', 'no-store')
      .send(pdf);
  };

  route(app, 'GET', '/v1/reports/:id/pdf', REPORT, async (req, reply) => {
    const report = await req.tx(async (q) => {
      const r = (await q.query('SELECT id, title, type, version_no, status, period, approved_at, released_at, content FROM reports WHERE id = $1', [(req.params as { id: string }).id])).rows[0];
      if (!r) throw notFound('Report');
      // A draft has no frozen content yet: its figures are only fixed when it is submitted for review.
      if (!r.content || Object.keys(r.content).length === 0) throw conflict('Submit the report for review first: its figures are frozen then', 'NOT_FROZEN');
      return r as PdfReport;
    });
    return sendPdf(req, reply, report, 'staff');
  });

  route(app, 'GET', '/v1/me/reports/:id/pdf', { auth: 'client' }, async (req, reply) => {
    const report = await req.tx(async (q) => {
      // The approved snapshot, never the working copy, and released reports only (also enforced by RLS).
      const r = (
        await q.query(
          `SELECT r.id, r.title, r.type, r.version_no, r.status, r.period, r.approved_at, r.released_at, v.snapshot AS content
           FROM reports r JOIN versions v ON v.id = r.snapshot_version_id WHERE r.id = $1 AND r.status = 'released'`,
          [(req.params as { id: string }).id],
        )
      ).rows[0];
      if (!r) throw notFound('Report');
      return r as PdfReport;
    });
    return sendPdf(req, reply, report, 'client');
  });

  // ── Downloads (fix list M12) ─────────────────────────────────────────
  // The report is printed or saved as CSV in the browser; the print and CSV buttons call
  // this first so each copy that leaves the system is in the audit trail (spec 1.11).
  const download = z.object({ format: z.enum(['print', 'csv']) });
  route(app, 'POST', '/v1/reports/:id/download', REPORT, async (req) => {
    const { format } = parse(download, req.body);
    return req.tx(async (q) => {
      const r = (await q.query('SELECT id, version_no, status FROM reports WHERE id = $1', [(req.params as { id: string }).id])).rows[0];
      if (!r) throw notFound('Report');
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.download', entity: 'reports', entityId: r.id, after: { format, version_no: r.version_no, status: r.status } });
      return { recorded: true };
    });
  });
  route(app, 'POST', '/v1/me/reports/:id/download', { auth: 'client' }, async (req) => {
    const { format } = parse(download, req.body);
    return req.tx(async (q) => {
      const r = (await q.query(`SELECT id, version_no FROM reports WHERE id = $1 AND status = 'released'`, [(req.params as { id: string }).id])).rows[0];
      if (!r) throw notFound('Report');
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'report.download', entity: 'reports', entityId: r.id, after: { format, version_no: r.version_no } });
      return { recorded: true };
    });
  });
}
