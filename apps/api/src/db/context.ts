import type { Database, Queryable } from './types';

export type ContextRole =
  | 'super_admin'
  | 'admin'
  | 'consultant'
  | 'client'
  | 'onboarding'
  | 'anonymous'
  | 'system';

export type DbContext = {
  role: ContextRole;
  actorId: string | null;
  businessId: string | null;
};

/**
 * The ONLY way application code touches the database. Every request runs in a
 * transaction that first drops to the non-owner egf_app role (so FORCE RLS
 * applies even if the login role is privileged) and sets the tenant context
 * with transaction-local settings, which is safe behind a transaction-mode pooler.
 */
export function withContext<T>(db: Database, ctx: DbContext, fn: (q: Queryable) => Promise<T>): Promise<T> {
  return db.transaction(async (q) => {
    await q.query('SET LOCAL ROLE egf_app');
    await q.query(
      `SELECT set_config('app.role', $1, true), set_config('app.actor_id', $2, true),
              set_config('app.business_id', $3, true)`,
      [ctx.role, ctx.actorId ?? '', ctx.businessId ?? ''],
    );
    return fn(q);
  });
}
