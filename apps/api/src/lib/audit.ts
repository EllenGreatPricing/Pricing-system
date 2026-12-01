import type { Queryable } from '../db/types';

export type AuditEntry = {
  actorType: 'staff' | 'client' | 'onboarding' | 'system' | 'anonymous';
  actorId: string | null;
  businessId?: string | null;
  action: string;
  entity?: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  outcome?: 'success' | 'denied' | 'failed';
  ip?: string;
};

const SECRET_KEYS = new Set(['password_hash', 'totp_secret', 'token_hash', 'password']);

function scrub(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(scrub);
  if (typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !SECRET_KEYS.has(k))
        .map(([k, v]) => [k, scrub(v)]),
    );
  }
  return value;
}

/** Writes in the caller's transaction: if the change rolls back, so does its audit row. */
export async function audit(q: Queryable, e: AuditEntry): Promise<void> {
  await q.query(
    `INSERT INTO audit_log (actor_type, actor_id, business_id, action, entity, entity_id, before, after, outcome, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      e.actorType,
      e.actorId,
      e.businessId ?? null,
      e.action,
      e.entity ?? null,
      e.entityId ?? null,
      e.before === undefined ? null : JSON.stringify(scrub(e.before)),
      e.after === undefined ? null : JSON.stringify(scrub(e.after)),
      e.outcome ?? 'success',
      e.ip ?? null,
    ],
  );
}
