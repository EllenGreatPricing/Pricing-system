import { loadConfig } from './config';
import { createDatabase } from './db/index';
import { migrate } from './db/migrate';
import { buildApp } from './app';

const config = loadConfig();
const db = await createDatabase(config.DATABASE_URL);
// Local convenience only: staging/production run migrations as a separate deploy step.
if (config.NODE_ENV !== 'production') await migrate(db, console.log);

const { app, deps } = await buildApp({ config, db, logger: true });

const shutdown = async () => {
  await app.close();
  await deps.queue.drain();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.PORT, host: '0.0.0.0' });
