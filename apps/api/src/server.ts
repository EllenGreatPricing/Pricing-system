import { loadConfig } from './config';
import { openDatabase } from './db/index';
import { migrate } from './db/migrate';
import { buildApp } from './app';
import { failInterruptedExports } from './services/export';
import { scheduleLicenceReminders } from './services/licence-reminders';

const config = loadConfig();
const db = await openDatabase(config);
// Local convenience only, for the embedded database. A hosted database is migrated as its
// owner in a separate step (npm run migrate), because the API's own login owns nothing.
if (config.DATABASE_URL.startsWith('pglite:')) await migrate(db, console.log);

const { app, deps } = await buildApp({ config, db, logger: true });
const interrupted = await failInterruptedExports(db);
if (interrupted) app.log.warn(`${interrupted} export(s) interrupted by the last restart were marked as failed`);

const stopReminders = scheduleLicenceReminders(db, deps.mailer, config, (err) => app.log.error({ err }, 'licence reminders failed'));

const shutdown = async () => {
  stopReminders();
  await app.close();
  await deps.queue.drain();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.PORT, host: '0.0.0.0' });
