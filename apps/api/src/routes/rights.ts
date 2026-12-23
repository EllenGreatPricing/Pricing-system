import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { route } from '../guard';
import { audit } from '../lib/audit';
import { notifyStaff } from '../lib/notify';
import { parse } from '../lib/validate';
import { RIGHT_ROLES, rightDef, rightsMatrix } from '../lib/rights';
import { badRequest } from '../errors';

const SUPER = { auth: 'staff', roles: ['super_admin'] } as const;

/**
 * The Super Admin's control over what the other roles may do. Reading and changing the
 * switches is the Super Admin's alone, here and in the database (migration 022).
 */
export function rightsRoutes(app: FastifyInstance) {
  route(app, 'GET', '/v1/role-rights', SUPER, async (req) =>
    req.tx(async (q) => ({ roles: RIGHT_ROLES, rights: await rightsMatrix(q) })),
  );

  route(app, 'PUT', '/v1/role-rights', SUPER, async (req) => {
    const body = parse(
      z.object({ role: z.enum(['admin', 'consultant', 'client']), right: z.string().max(64), allowed: z.boolean() }),
      req.body,
    );
    const def = rightDef(body.right);
    if (!def || !(body.role in def.defaults)) throw badRequest('This right does not apply to that role', { right: 'Does not apply to this role' });
    const roleName = RIGHT_ROLES.find((r) => r.key === body.role)!.label;
    return req.tx(async (q) => {
      const before = (await q.query<{ allowed: boolean }>('SELECT allowed FROM role_rights WHERE role = $1 AND right_key = $2', [body.role, body.right])).rows[0]?.allowed
        ?? def.defaults[body.role as keyof typeof def.defaults]!;
      await q.query(
        `INSERT INTO role_rights (role, right_key, allowed, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (role, right_key) DO UPDATE SET allowed = EXCLUDED.allowed, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [body.role, body.right, body.allowed, req.auditActor().actorId],
      );
      if (before !== body.allowed) {
        await audit(q, {
          ...req.auditActor(), action: 'role.rights', entity: 'role_rights',
          before: { role: body.role, right: body.right, allowed: before },
          after: { role: body.role, right: body.right, allowed: body.allowed },
        });
        // The other Super Admins hear about it; whoever made the change does not.
        await notifyStaff(q, {
          event: 'role_rights_changed', businessId: null, audience: ['super_admin'], exclude: req.auditActor().actorId,
          payload: { summary: `${roleName}: “${def.label}” turned ${body.allowed ? 'on' : 'off'}` },
        });
      }
      return { roles: RIGHT_ROLES, rights: await rightsMatrix(q) };
    });
  });
}
