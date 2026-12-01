import { PGlite } from '@electric-sql/pglite';
import type { Database, Queryable } from './types';

/**
 * Embedded Postgres (WASM) for local development and the test suite.
 * Same SQL, same RLS, same triggers. Never used in production (config refuses it).
 */
export function createPgliteDatabase(dataDir?: string): Database {
  const db = new PGlite(dataDir, {
    parsers: { 1700: (v: string) => v, 1082: (v: string) => v, 20: (v: string) => v },
  });
  return {
    async transaction(fn) {
      return db.transaction(async (tx) => {
        const q: Queryable = {
          query: async (sql, params) => {
            const r = await tx.query(sql, params as any[]);
            return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length };
          },
        };
        return fn(q);
      });
    },
    async execAsOwner(sql) {
      await db.exec(sql);
    },
    close: () => db.close(),
  };
}
