/**
 * Checks a Supabase project before the first deployment and creates the
 * private storage bucket. Run after `npm run migrate`, with the production
 * environment variables set:  npm run supabase:setup -w @egf/api
 */
import { loadConfig } from '../config';
import { openDatabase } from '../db/index';
import { checkHostedDatabase } from '../db/hosted-check';
import { SupabaseStorage } from '../lib/storage';

const cfg = loadConfig();
if (cfg.DATABASE_URL.startsWith('pglite:')) throw new Error('DATABASE_URL still points at the embedded database');

const db = await openDatabase(cfg);
try {
  for (const line of await checkHostedDatabase(db)) console.log(`database: ${line}`);
} finally {
  await db.close();
}

if (cfg.STORAGE_DRIVER === 'supabase') {
  const storage = new SupabaseStorage(
    { url: cfg.SUPABASE_URL!, secretKey: cfg.SUPABASE_SECRET_KEY!, bucket: cfg.SUPABASE_STORAGE_BUCKET },
    cfg.URL_SIGNING_SECRET,
    cfg.API_BASE_URL,
  );
  console.log(`storage: private bucket "${cfg.SUPABASE_STORAGE_BUCKET}" ${await storage.ensureBucket()}`);
  const probe = `setup-check/${Date.now()}.txt`;
  await storage.put(probe, Buffer.from('ok'));
  if ((await storage.get(probe)).toString() !== 'ok') throw new Error('storage read-back did not match');
  await storage.deletePrefix('setup-check');
  console.log('storage: write, read and delete all work');
} else {
  console.log('storage: STORAGE_DRIVER is "local", so the bucket was not checked');
}
