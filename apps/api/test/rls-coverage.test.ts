import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgliteDatabase } from '../src/db/pglite';
import { migrate } from '../src/db/migrate';
import type { Database } from '../src/db/types';

let db: Database;
beforeAll(async () => {
  db = createPgliteDatabase();
  await migrate(db);
});
afterAll(() => db.close());

describe('row-level security coverage (CI gate)', () => {
  it('every table with a business_id column has RLS enabled, forced, and a policy', async () => {
    const rows = (
      await db.transaction((q) =>
        q.query<{ table_name: string; rls: boolean; forced: boolean; policies: number }>(`
          SELECT c.relname AS table_name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
                 (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname AND p.schemaname = 'public') AS policies
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND (EXISTS (SELECT 1 FROM information_schema.columns col
                         WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'business_id')
                 OR c.relname = 'businesses')
          ORDER BY 1`),
      )
    ).rows;
    expect(rows.length).toBeGreaterThan(20);
    const missing = rows.filter((r) => !r.rls || !r.forced || r.policies === 0).map((r) => r.table_name);
    expect(missing, `tables without full RLS: ${missing.join(', ')}`).toEqual([]);
  });

  it('the application role cannot delete from business tables (soft delete only)', async () => {
    const rows = (
      await db.transaction((q) =>
        q.query<{ table_name: string }>(`
          SELECT table_name FROM information_schema.role_table_grants
          WHERE grantee = 'egf_app' AND privilege_type = 'DELETE'`),
      )
    ).rows.map((r) => r.table_name).sort();
    // Line items are replaced wholesale; access grants and recovery codes are revocable. Business records are never deleted.
    expect(rows).toEqual(['business_access', 'direct_cost_items', 'recipe_lines', 'staff_recovery_codes']);
  });
});

describe('no route bypasses the request-scoped client', () => {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) files.push(p);
    }
  };
  walk(src);
  const rel = (p: string) => path.relative(src, p).replace(/\\/g, '/');

  it('only src/db touches the driver, raw transactions or owner execution', () => {
    const offenders = files
      .filter((f) => !rel(f).startsWith('db/'))
      .filter((f) => /from ['"](pg|@electric-sql\/pglite)['"]|\.transaction\(|execAsOwner\(/.test(readFileSync(f, 'utf8')))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('withContext is used only by the guard and the few pre-auth/background paths', () => {
    const users = files.filter((f) => /\bwithContext\(/.test(readFileSync(f, 'utf8'))).map(rel).sort();
    expect(users).toEqual(['guard.ts', 'routes/auth.ts', 'services/export.ts', 'services/jobs.ts', 'services/licence-reminders.ts', 'services/requests.ts']);
  });

  it('every route is registered through route(), which requires an access declaration', () => {
    const offenders = files
      .filter((f) => /\bapp\.(get|post|put|patch|delete)\(/.test(readFileSync(f, 'utf8')))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});
