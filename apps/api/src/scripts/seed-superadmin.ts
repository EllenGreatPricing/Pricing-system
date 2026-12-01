import { loadConfig } from '../config';
import { createDatabase } from '../db/index';
import { migrate } from '../db/migrate';
import { seedSuperAdmin } from '../db/seed';
import { passwordSchema } from '../auth/passwords';

// Usage: SUPERADMIN_EMAIL=... SUPERADMIN_NAME=... SUPERADMIN_PASSWORD=... npm run seed:superadmin
const email = process.env.SUPERADMIN_EMAIL;
const name = process.env.SUPERADMIN_NAME ?? 'Super Admin';
const password = process.env.SUPERADMIN_PASSWORD;
if (!email || !password) {
  console.error('Set SUPERADMIN_EMAIL and SUPERADMIN_PASSWORD');
  process.exit(1);
}
const check = passwordSchema.safeParse(password);
if (!check.success) {
  console.error(check.error.issues.map((i) => i.message).join('; '));
  process.exit(1);
}

const cfg = loadConfig();
const db = await createDatabase(cfg.DATABASE_URL);
await migrate(db, console.log);
const s = await seedSuperAdmin(db, email, name, password);
console.log(`SuperAdmin created: ${s.email} (${s.id}). Two-factor enrolment happens at first login.`);
await db.close();
