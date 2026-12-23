import { loadConfig } from './config';
import { openDatabase } from './db/index';
import { migrate } from './db/migrate';
import { missingMigrations } from './db/schema-check';
import { buildApp } from './app';
import { scheduleLicenceReminders } from './services/licence-reminders';
import { scheduleRequestReconcile } from './services/requests';

const config = loadConfig();
const db = await openDatabase(config);
// Local convenience only, for the embedded database. A hosted database is migrated as its
// owner in a separate step (npm run migrate), because the API's own login owns nothing.
if (config.DATABASE_URL.startsWith('pglite:')) await migrate(db, console.log);

const { app, deps } = await buildApp({ config, db, logger: true });
// Said loudly at start-up; /health also fails until the migrations are applied.
const missing = await missingMigrations(db).catch((err) => { app.log.error({ err }, 'could not check migrations'); return []; });
if (missing.length) app.log.error({ missing }, `database is missing ${missing.length} migration(s): run npm run migrate as the database owner`);
// Task 01: links sent to staff and clients are built from APP_BASE_URL, so it should be the branded address.
if (config.NODE_ENV === 'production' && /\.onrender\.com$/i.test(new URL(config.APP_BASE_URL).hostname)) {
  app.log.warn('APP_BASE_URL is still the Render address: links sent to people will show it. Set it to the branded address once the custom domain is verified (docs/render.md).');
}
// Exports requested before a restart are still queued in the database; the worker picks them up.
deps.queue.start();

const stopReminders = scheduleLicenceReminders(db, deps.mailer, config, (err) => app.log.error({ err }, 'licence reminders failed'));

// Development task B: payments a notification missed, and paid requests still without their business.
const stopReconcile = scheduleRequestReconcile(deps, (err) => app.log.error({ err }, 'request reconciliation failed'));
if (!config.PAYSTACK_SECRET_KEY) app.log.warn('PAYSTACK_SECRET_KEY is not set: payment links cannot be issued and payment notifications are refused.');
if (!config.INTAKE_SECRET) app.log.warn('INTAKE_SECRET is not set: food costing requests from the website are refused.');

const shutdown = async () => {
  stopReminders();
  stopReconcile();
  await app.close(); // stops the export worker after the job in hand
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.PORT, host: '0.0.0.0' });
