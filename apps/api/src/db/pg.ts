import pg from 'pg';
import type { Database, Queryable } from './types';

// Dates stay 'YYYY-MM-DD' strings; numeric (1700) and int8 already arrive as strings.
pg.types.setTypeParser(1082, (v) => v);

export type PgOptions = { caCert?: string; poolMax?: number };

/**
 * With a CA certificate the connection is always encrypted and the server is
 * verified against it. The sslmode parameters are taken off the URL, because
 * the driver lets them override the certificate given here.
 */
export function pgPoolConfig(connectionString: string, opts: PgOptions = {}): pg.PoolConfig {
  const max = opts.poolMax ?? 10;
  if (!opts.caCert) return { connectionString, max };
  const url = new URL(connectionString);
  for (const p of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) url.searchParams.delete(p);
  return { connectionString: url.toString(), max, ssl: { ca: opts.caCert.replace(/\\n/g, '\n'), rejectUnauthorized: true } };
}

export function createPgDatabase(connectionString: string, opts: PgOptions = {}): Database {
  const pool = new pg.Pool(pgPoolConfig(connectionString, opts));
  // An idle connection dropped by the host or its pooler must not crash the process.
  pool.on('error', (err) => console.error('idle database connection failed:', err.message));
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
