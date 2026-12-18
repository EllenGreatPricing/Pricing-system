import { loadConfig } from './config';
import { openDatabase } from './db/index';
import { migrate } from './db/migrate';
import { buildApp } from './app';
import { scheduleLicenceReminders } from './services/licence-reminders';

const config = loadConfig();
const db = await openDatabase(config);
// Local convenience only, for the embedded database. A hosted database is migrated as its
// owner in a separate step (npm run migrate), because the API's own login owns nothing.
if (config.DATABASE_URL.startsWith('pglite:')) await migrate(db, console.log);

const { app, deps } = await buildApp({ config, db, logger: true });
// Exports requested before a restart are still queued in the database; the worker picks them up.
deps.queue.start();

const stopReminders = scheduleLicenceReminders(db, deps.mailer, config, (err) => app.log.error({ err }, 'licence reminders failed'));

const shutdown = async () => {
  stopReminders();
  await app.close(); // stops the export worker after the job in hand
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.PORT, host: '0.0.0.0' });
