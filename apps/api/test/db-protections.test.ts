import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgliteDatabase } from '../src/db/pglite';
import { migrate } from '../src/db/migrate';
import { seedSuperAdmin } from '../src/db/seed';
import { withContext, type DbContext } from '../src/db/context';
import type { Database } from '../src/db/types';

let db: Database;
let superId: string;
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

const as = <T>(ctx: Partial<DbContext>, fn: Parameters<typeof withContext<T>>[2]) =>
  withContext(db, { role: 'admin', actorId: null, businessId: null, ...ctx }, fn);

beforeAll(async () => {
  db = createPgliteDatabase();
  await migrate(db);
  superId = (await seedSuperAdmin(db, 'owner@x.test', 'Owner', 'password-123456')).id;
  // Fixture data inserted as owner.
  await db.execAsOwner(`
    INSERT INTO businesses (id, client_name, business_name, contact_email) VALUES
      ('${A}', 'A', 'Alpha', 'a@x.test'), ('${B}', 'B', 'Beta', 'b@x.test');
    INSERT INTO reports (business_id, type, title, status) VALUES
      ('${A}', 'costing', 'A draft', 'draft'), ('${A}', 'costing', 'A released', 'released'),
      ('${B}', 'costing', 'B released', 'released');
    INSERT INTO versions (business_id, entity, entity_id, version_no, snapshot, engine_version)
      VALUES ('${A}', 'reports', gen_random_uuid(), 1, '{}', '1.0.0');
    INSERT INTO audit_log (actor_type, action, outcome) VALUES ('system', 'test', 'success');
  `);
});
afterAll(() => db.close());

describe('tenant isolation in the database', () => {
  it('a client context sees only its own business', async () => {
    const rows = await as({ role: 'client', businessId: A }, (q) => q.query('SELECT id FROM businesses'));
    expect(rows.rows.map((r) => r.id)).toEqual([A]);
  });

  it('no context sees nothing', async () => {
    const rows = await as({ role: 'anonymous' }, (q) => q.query('SELECT id FROM reports'));
    expect(rows.rows).toEqual([]);
  });

  it('cannot write a row into another tenant', async () => {
    await expect(
      as({ role: 'consultant', businessId: A }, (q) => q.query(`INSERT INTO reports (business_id, type, title) VALUES ($1, 'costing', 'x')`, [B])),
    ).rejects.toThrow(/row-level security/);
  });

  it('a client sees only released reports (restrictive policy)', async () => {
    const rows = await as({ role: 'client', businessId: A }, (q) => q.query('SELECT title FROM reports ORDER BY title'));
    expect(rows.rows.map((r) => r.title)).toEqual(['A released']);
  });

  it('staff in the same tenant see drafts', async () => {
    const rows = await as({ role: 'consultant', businessId: A }, (q) => q.query('SELECT title FROM reports ORDER BY title'));
    expect(rows.rows.map((r) => r.title)).toEqual(['A draft', 'A released']);
  });

  it('the SuperAdmin context sees every tenant', async () => {
    const rows = await as({ role: 'super_admin' }, (q) => q.query('SELECT count(*)::int AS n FROM reports'));
    expect(rows.rows[0].n).toBe(3);
  });
});

describe('SuperAdmin protection triggers', () => {
  it('blocks deactivating the SuperAdmin through the application role', async () => {
    await expect(as({ role: 'super_admin', actorId: superId }, (q) => q.query(`UPDATE staff_accounts SET status = 'deactivated' WHERE id = $1`, [superId]))).rejects.toThrow(/cannot be changed/);
  });
  it('blocks changing the SuperAdmin role', async () => {
    await expect(as({ role: 'super_admin' }, (q) => q.query(`UPDATE staff_accounts SET role = 'admin' WHERE id = $1`, [superId]))).rejects.toThrow(/cannot be changed/);
  });
  it('blocks creating a second SuperAdmin', async () => {
    await expect(
      as({ role: 'super_admin' }, (q) => q.query(`INSERT INTO staff_accounts (email, full_name, password_hash, role) VALUES ('x@x.test', 'X', 'h', 'super_admin')`)),
    ).rejects.toThrow(/cannot be created/);
  });
  it('lets the database owner add a second active SuperAdmin (020), never the application', async () => {
    const second = await seedSuperAdmin(db, 'second-owner@x.test', 'Second Owner', 'password-123456');
    const active = await db.transaction((q) => q.query(`SELECT count(*)::int AS n FROM staff_accounts WHERE role = 'super_admin' AND status = 'active'`));
    expect(active.rows[0].n).toBe(2);
    // Still protected from the application, like the first.
    await expect(as({ role: 'super_admin', actorId: superId }, (q) => q.query(`UPDATE staff_accounts SET status = 'deactivated' WHERE id = $1`, [second.id]))).rejects.toThrow(/cannot be changed/);
    await expect(seedSuperAdmin(db, 'SECOND-OWNER@x.test', 'Again', 'password-123456')).rejects.toThrow(/already exists/);
  });
  it('still allows the SuperAdmin to update their own password', async () => {
    await as({ role: 'super_admin' }, (q) => q.query(`UPDATE staff_accounts SET password_hash = 'new' WHERE id = $1`, [superId]));
  });
});

describe('append-only records', () => {
  it('approved snapshots cannot be updated or deleted', async () => {
    await expect(as({ role: 'super_admin' }, (q) => q.query(`UPDATE versions SET snapshot = '{"x":1}'`))).rejects.toThrow();
    await expect(as({ role: 'super_admin' }, (q) => q.query(`DELETE FROM versions`))).rejects.toThrow();
  });
  it('audit rows cannot be updated or deleted', async () => {
    await expect(as({ role: 'super_admin' }, (q) => q.query(`UPDATE audit_log SET action = 'tampered'`))).rejects.toThrow();
    await expect(as({ role: 'super_admin' }, (q) => q.query(`DELETE FROM audit_log`))).rejects.toThrow();
  });
});
