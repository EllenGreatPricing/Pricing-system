import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { route } from '../guard';
import { paging, parse, uuid } from '../lib/validate';

/**
 * SuperAdmin: everything. Admin: entries for businesses they can access, plus their own.
 * Consultant: their own actions. Visibility is enforced by the audit_log RLS policy.
 */
export function auditRoutes(app: FastifyInstance) {
  route(app, 'GET', '/v1/audit', { auth: 'staff' }, async (req) => {
    const f = parse(
      paging.extend({
        business_id: uuid.optional(),
        entity: z.string().max(64).optional(),
        from: z.string().datetime({ offset: true }).optional(),
        to: z.string().datetime({ offset: true }).optional(),
      }),
      req.query,
    );
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (f.business_id) add('business_id = ?', f.business_id);
    if (f.entity) add('entity = ?', f.entity);
    if (f.from) add('at >= ?', f.from);
    if (f.to) add('at <= ?', f.to);
    params.push(f.limit, f.offset);
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT * FROM audit_log ${clause} ORDER BY at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params,
        )
      ).rows,
      limit: f.limit,
      offset: f.offset,
    }));
  });
}
