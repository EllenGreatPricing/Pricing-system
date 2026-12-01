import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Database } from './types';

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../db/migrations',
);

/** Applies db/migrations/*.sql in order, once each. Runs as the database owner. */
export async function migrate(db: Database, log: (m: string) => void = () => {}): Promise<string[]> {
  await db.execAsOwner(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied = new Set(
    (await db.transaction((q) => q.query<{ name: string }>('SELECT name FROM schema_migrations'))).rows.map(
      (r) => r.name,
    ),
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    if (!/^[\w.-]+$/.test(file)) throw new Error(`Bad migration file name: ${file}`);
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    await db.execAsOwner(`BEGIN;\n${sql}\nINSERT INTO schema_migrations (name) VALUES ('${file}');\nCOMMIT;`);
    log(`applied ${file}`);
    ran.push(file);
  }
  return ran;
}
