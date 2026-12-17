import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { requireStaff, route } from '../guard';
import { paging, parse, uuid } from '../lib/validate';
import { notFound } from '../errors';

/** A staff member's own notification list (spec 1.16, fix list M9). */
export function notificationRoutes(app: FastifyInstance) {
  route(app, 'GET', '/v1/notifications', { auth: 'staff' }, async (req) => {
    const me = requireStaff(req);
    const f = parse(paging.extend({ unread: z.enum(['true', 'false']).optional() }), req.query);
    return req.tx(async (q) => {
      const unreadOnly = f.unread === 'true';
      const items = (
        await q.query(
          `SELECT n.id, n.template AS event, n.payload, n.business_id, b.business_name, n.created_at, n.read_at
           FROM notifications n LEFT JOIN businesses b ON b.id = n.business_id
           WHERE n.recipient_type = 'staff' AND n.recipient_id = $1 AND ($2::boolean IS FALSE OR n.read_at IS NULL)
           ORDER BY n.created_at DESC LIMIT $3 OFFSET $4`,
          [me.id, unreadOnly, f.limit, f.offset],
        )
      ).rows;
      const unread = (await q.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM notifications WHERE recipient_type = 'staff' AND recipient_id = $1 AND read_at IS NULL`, [me.id])).rows[0]!.n;
      return { items, unread, limit: f.limit, offset: f.offset };
    });
  });

  route(app, 'POST', '/v1/notifications/:id/read', { auth: 'staff' }, async (req) => {
    const me = requireStaff(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return req.tx(async (q) => {
      const r = (await q.query(
        `UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND recipient_type = 'staff' AND recipient_id = $2 RETURNING id, read_at`,
        [id, me.id])).rows[0];
      if (!r) throw notFound('Notification');
      return r;
    });
  });

  route(app, 'POST', '/v1/notifications/read-all', { auth: 'staff' }, async (req) => {
    const me = requireStaff(req);
    return req.tx(async (q) => ({
      marked: (await q.query(`UPDATE notifications SET read_at = now() WHERE recipient_type = 'staff' AND recipient_id = $1 AND read_at IS NULL`, [me.id])).rowCount,
    }));
  });
}
