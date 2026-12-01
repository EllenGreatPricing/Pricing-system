import { loadConfig } from '../config';
import { createDatabase } from './index';
import { migrate } from './migrate';

const cfg = loadConfig();
const db = await createDatabase(cfg.DATABASE_URL);
const ran = await migrate(db, console.log);
console.log(ran.length ? `${ran.length} migration(s) applied` : 'database is up to date');
await db.close();
