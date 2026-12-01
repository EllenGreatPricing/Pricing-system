import pg from 'pg';
import type { Database, Queryable } from './types';

// Dates stay 'YYYY-MM-DD' strings; numeric (1700) and int8 already arrive as strings.
pg.types.setTypeParser(1082, (v) => v);

export function createPgDatabase(connectionString: string): Database {
  const pool = new pg.Pool({ connectionString, max: 10 });
  return {
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const q: Queryable = {
          query: async (sql, params) => {
            const r = await client.query(sql, params as unknown[]);
            return { rows: r.rows, rowCount: r.rowCount ?? r.rows.length };
          },
        };
        const out = await fn(q);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async execAsOwner(sql) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}
