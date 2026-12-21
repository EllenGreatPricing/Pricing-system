import { readdir } from 'node:fs/promises';
import { MIGRATIONS_DIR } from './migrate';
import type { Database } from './types';

/** The migration that added app.applied_migrations(). Until it is applied the list cannot be read. */
const CHECK_MIGRATION = '018_schema_check.sql';

/**
 * Migration files this build ships with that the database has not applied. Read through
 * app.applied_migrations() as the API's own role. When that function is itself missing, every
 * file from 018 on is reported, since none of them can be confirmed.
 */
export async function missingMigrations(db: Database): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  try {
    const applied = await db.transaction(async (q) => {
      await q.query('SET LOCAL ROLE egf_app');
      return (await q.query<{ name: string }>('SELECT app.applied_migrations() AS name')).rows.map((r) => r.name);
    });
    const have = new Set(applied);
    return files.filter((f) => !have.has(f));
  } catch (err) {
    if ((err as { code?: string }).code === '42883') return files.filter((f) => f >= CHECK_MIGRATION);
    throw err;
  }
}

/**
 * Remembers a passing check, so /health costs no query once the schema is known to be current;
 * while it is behind, every call checks again, so applying the migrations clears it without a restart.
 */
export function schemaChecker(db: Database) {
  let current = false;
  return async (): Promise<string[]> => {
    if (current) return [];
    const missing = await missingMigrations(db);
    current = missing.length === 0;
    return missing;
  };
}
