import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { createPgliteDatabase } from '../src/db/pglite';
import { migrate } from '../src/db/migrate';
import { pgPoolConfig } from '../src/db/pg';
import { SupabaseStorage, createStorage } from '../src/lib/storage';

describe('hosted PostgreSQL (Supabase)', () => {
  it('leaves the Data API roles with nothing, now and for later tables', async () => {
    const db = createPgliteDatabase();
    // What a Supabase project looks like before the first migration.
    await db.execAsOwner(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;`);
    await migrate(db);
    const grants = () =>
      db.transaction(async (q) =>
        (await q.query<{ grantee: string; table_name: string }>(
          `SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'service_role')`,
        )).rows,
      );
    expect(await grants()).toEqual([]);
    await db.execAsOwner('CREATE TABLE later_table (id int)');
    expect(await grants()).toEqual([]);
    await db.close();
  });

  it('verifies the server against the CA certificate and ignores sslmode in the URL', () => {
    const plain = pgPoolConfig('postgres://u:p@db.example.test:5432/postgres?sslmode=require');
    expect(plain.ssl).toBeUndefined();
    const cfg = pgPoolConfig('postgres://u:p@db.example.test:6543/postgres?sslmode=no-verify', { caCert: 'LINE1\nLINE2', poolMax: 4 });
    expect(cfg.connectionString).toBe('postgres://u:p@db.example.test:6543/postgres');
    expect(cfg.ssl).toEqual({ ca: 'LINE1\nLINE2', rejectUnauthorized: true });
    expect(cfg.max).toBe(4);
  });

  it('refuses the Supabase storage driver without its URL and key', () => {
    expect(() => loadConfig({ STORAGE_DRIVER: 'supabase' })).toThrow(/SUPABASE_URL/);
    expect(loadConfig({ SUPABASE_URL: '', DATABASE_CA_CERT: '' }).STORAGE_DRIVER).toBe('local');
    const cfg = loadConfig({ STORAGE_DRIVER: 'supabase', SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_0123456789abcdef' });
    expect(createStorage(cfg)).toBeInstanceOf(SupabaseStorage);
  });
});

describe('Supabase Storage driver', () => {
  /** An in-memory stand-in for the Storage REST API. */
  function fake() {
    const objects = new Map<string, Buffer>();
    const calls: string[] = [];
    const fetcher = (async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      const route = decodeURIComponent(url.pathname.replace('/storage/v1', ''));
      const method = init.method ?? 'GET';
      calls.push(`${method} ${route}`);
      if (init.headers?.apikey !== 'sb_secret_0123456789abcdef') return new Response('no key', { status: 401 });
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (method === 'POST' && route === '/object/list/docs') {
        const { prefix, limit, offset } = JSON.parse(init.body);
        const names = new Map<string, string | null>();
        for (const key of objects.keys()) {
          if (!key.startsWith(`${prefix}/`)) continue;
          const [head, ...rest] = key.slice(prefix.length + 1).split('/');
          names.set(head!, rest.length ? null : 'id');
        }
        return json([...names].map(([name, id]) => ({ name, id })).slice(offset, offset + limit));
      }
      if (method === 'DELETE' && route === '/object/docs') {
        for (const k of JSON.parse(init.body).prefixes) objects.delete(k);
        return json([]);
      }
      const key = route.replace('/object/docs/', '');
      if (method === 'POST') {
        if (init.headers['x-upsert'] !== 'true') return json({ error: 'Duplicate' }, 409);
        objects.set(key, Buffer.from(init.body));
        return json({ Key: key });
      }
      return objects.has(key) ? new Response(new Uint8Array(objects.get(key)!)) : json({ error: 'not_found' }, 404);
    }) as typeof fetch;
    const storage = new SupabaseStorage(
      { url: 'https://ref.supabase.co/', secretKey: 'sb_secret_0123456789abcdef', bucket: 'docs' },
      'x'.repeat(32),
      'http://api.test',
      fetcher,
    );
    return { storage, objects, calls };
  }

  it('stores, overwrites and reads a file', async () => {
    const { storage } = fake();
    await storage.put('businesses/b1/onboarding/a.pdf', Buffer.from('one'));
    await storage.put('businesses/b1/onboarding/a.pdf', Buffer.from('two'));
    expect((await storage.get('businesses/b1/onboarding/a.pdf')).toString()).toBe('two');
    await expect(storage.get('businesses/b1/missing.pdf')).rejects.toThrow(/404/);
    await expect(storage.get('../secrets')).rejects.toThrow(/Invalid storage key/);
  });

  it('removes everything under one business and nothing else', async () => {
    const { storage, objects } = fake();
    for (let i = 0; i < 130; i++) await storage.put(`businesses/b1/exports/${i}.json`, Buffer.from('x'));
    await storage.put('businesses/b1/onboarding/docs/deep.pdf', Buffer.from('x'));
    await storage.put('businesses/b10/keep.pdf', Buffer.from('x'));
    await storage.put('businesses/b2/keep.pdf', Buffer.from('x'));
    await storage.deletePrefix('businesses/b1');
    expect([...objects.keys()].sort()).toEqual(['businesses/b10/keep.pdf', 'businesses/b2/keep.pdf']);
  });

  it('signs links that the API serves itself, so the bucket stays private', async () => {
    const { storage } = fake();
    const url = new URL(storage.signedUrl('businesses/b1/a.pdf', 600, 'a.pdf'));
    expect(url.origin + url.pathname).toBe('http://api.test/v1/files');
    expect(storage.verify('businesses/b1/a.pdf', Number(url.searchParams.get('exp')), url.searchParams.get('sig')!)).toBe(true);
    expect(storage.verify('businesses/b2/a.pdf', Number(url.searchParams.get('exp')), url.searchParams.get('sig')!)).toBe(false);
  });
});
