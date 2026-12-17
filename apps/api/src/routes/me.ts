import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app';
import { contextRole, actorId, route } from '../guard';
import { audit } from '../lib/audit';
import { SIGNED_URL_TTL_SECONDS } from '../lib/storage';
import { runExport } from '../services/export';
import { notFound } from '../errors';
import { z } from 'zod';
import { parse } from '../lib/validate';
import { effectiveLicenceSql } from '../lib/engagement';

export function meRoutes(app: FastifyInstance, { db, storage, queue, config }: AppDeps) {
  route(app, 'GET', '/v1/me', { auth: 'staff_or_client', clientGate: 'none' }, async (req) => {
    const a = req.actor;
    if (a.kind === 'staff') {
      return req.tx(async (q) => {
        const s = (
          await q.query(
            `SELECT id, email, full_name, role, can_approve_reports, can_assign_consultants, can_manage_workspaces, totp_enabled
             FROM staff_accounts WHERE id = $1`,
            [a.id],
          )
        ).rows[0];
        return { kind: 'staff', ...s };
      });
    }
    return req.tx(async (q) => {
      // Explicit column list: internal_notes and assignment details stay internal.
      const b = (
        await q.query(
          `SELECT b.id, b.business_name, b.client_name, b.workspace_status, b.currency, ${effectiveLicenceSql('$2')} AS licence_status,
                  l.starts_on AS licence_starts_on, l.expires_on AS licence_expires_on
           FROM businesses b LEFT JOIN licences l ON l.business_id = b.id WHERE b.id = $1`,
          [req.businessId, config.APP_TIMEZONE],
        )
      ).rows[0];
      return { kind: 'client', business: b, canEdit: a.kind === 'client' && a.workspaceStatus === 'active' && a.licenceActive };
    });
  });

  async function queueExport(req: FastifyRequest, audience: 'staff' | 'client') {
    const a = req.auditActor();
    // One JSON file, or one CSV file per table for opening in a spreadsheet.
    const { format } = parse(z.object({ format: z.enum(['json', 'csv']).default('json') }), req.body);
    const job = await req.tx(async (q) => {
      const j = (
        await q.query(
          `INSERT INTO export_jobs (business_id, requested_by_type, requested_by, audience, format) VALUES ($1, $2, $3, $4, $5) RETURNING id, status, format, created_at`,
          [req.businessId, audience, a.actorId, audience, format],
        )
      ).rows[0];
      await audit(q, { ...a, businessId: req.businessId, action: 'export.request', entity: 'export_jobs', entityId: j.id, after: { format } });
      return j;
    });
    const ctx = { role: contextRole(req.actor), actorId: actorId(req.actor), businessId: req.businessId };
    queue.enqueue(runExport(db, storage, ctx, job.id, audience, format));
    return job;
  }

  route(app, 'POST', '/v1/businesses/:id/export', { auth: 'staff', business: { param: 'id' } }, async (req, reply) =>
    reply.code(202).send(await queueExport(req, 'staff')),
  );

  // Clients may always export their own data, even when suspended or unlicensed.
  route(app, 'POST', '/v1/me/export', { auth: 'client', clientGate: 'none' }, async (req, reply) =>
    reply.code(202).send(await queueExport(req, 'client')),
  );

  const exportStatus = (audience: 'staff' | 'client') => async (req: FastifyRequest) => {
    const id = (req.params as { id: string }).id;
    return req.tx(async (q) => {
      const j = (await q.query('SELECT id, status, format, storage_key, files, error, created_at, completed_at FROM export_jobs WHERE id = $1 AND audience = $2', [id, audience])).rows[0];
      if (!j) throw notFound('Export');
      const { storage_key, files, ...rest } = j;
      if (j.status === 'done') {
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'export.download_url', entity: 'export_jobs', entityId: id });
      }
      return {
        ...rest,
        url: j.status === 'done' && storage_key ? storage.signedUrl(storage_key, SIGNED_URL_TTL_SECONDS, `export-${id}.json`) : null,
        files: j.status === 'done' && Array.isArray(files)
          ? (files as { table: string; key: string; rows: number }[]).map((f) => ({ table: f.table, rows: f.rows, url: storage.signedUrl(f.key, SIGNED_URL_TTL_SECONDS, `${f.table}.csv`) }))
          : null,
      };
    });
  };
  route(app, 'GET', '/v1/exports/:id', { auth: 'staff', business: { param: 'id', entity: 'export_jobs' } }, exportStatus('staff'));
  route(app, 'GET', '/v1/me/exports/:id', { auth: 'client', clientGate: 'none' }, exportStatus('client'));
}
