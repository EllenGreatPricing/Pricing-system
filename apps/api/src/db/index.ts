import type { Database } from './types';
import { createPgDatabase } from './pg';

export async function createDatabase(url: string): Promise<Database> {
  if (url.startsWith('pglite:')) {
    const { createPgliteDatabase } = await import('./pglite');
    const dir = url.slice('pglite:'.length);
    return createPgliteDatabase(dir === 'memory' || dir === '' ? undefined : dir);
  }
  return createPgDatabase(url);
}
export type { Database, Queryable } from './types';
