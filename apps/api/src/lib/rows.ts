import type { Queryable } from '../db/types';
import { conflict, notFound } from '../errors';

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Optimistic-locking update. Only whitelisted columns are written; the row's
 * row_version must match what the caller last read, else 409 STALE_VERSION.
 */
export async function patchRow<T = any>(
  q: Queryable,
  table: string,
  id: string,
  rowVersion: number,
  changes: Record<string, unknown>,
  allowed: readonly string[],
): Promise<{ before: T; after: T }> {
  if (!IDENT.test(table)) throw new Error('bad table');
  const cols = Object.keys(changes).filter((k) => allowed.includes(k) && changes[k] !== undefined);
  for (const c of cols) if (!IDENT.test(c)) throw new Error('bad column');

  const before = (await q.query<T>(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!before) throw notFound();
  if ((before as unknown as { row_version: number }).row_version !== rowVersion) {
    throw conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
  }
  if (cols.length === 0) return { before, after: before };

  const set = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
  const values = cols.map((c) => {
    const v = changes[c];
    return v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
  });
  const after = (await q.query<T>(`UPDATE ${table} SET ${set} WHERE id = $1 RETURNING *`, [id, ...values])).rows[0]!;
  return { before, after };
}

export function pick<T extends Record<string, unknown>>(obj: T, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k))) as Partial<T>;
}
