import type { Config } from '../config';
import type { Database } from './types';
import { createPgDatabase, type PgOptions } from './pg';

export async function createDatabase(url: string, opts: PgOptions = {}): Promise<Database> {
  if (url.startsWith('pglite:')) {
    const { createPgliteDatabase } = await import('./pglite');
    const dir = url.slice('pglite:'.length);
    return createPgliteDatabase(dir === 'memory' || dir === '' ? undefined : dir);
  }
  return createPgDatabase(url, opts);
}

/** Opens the database the configuration names, with its TLS and pool settings. */
export const openDatabase = (cfg: Pick<Config, 'DATABASE_URL' | 'DATABASE_CA_CERT' | 'DATABASE_POOL_MAX'>) =>
  createDatabase(cfg.DATABASE_URL, { caCert: cfg.DATABASE_CA_CERT, poolMax: cfg.DATABASE_POOL_MAX });
export type { Database, Queryable } from './types';
