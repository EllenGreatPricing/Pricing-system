import { loadConfig } from '../config';
import { openDatabase } from './index';
import { migrate } from './migrate';

const cfg = loadConfig();
const db = await openDatabase(cfg);
const ran = await migrate(db, console.log);
console.log(ran.length ? `${ran.length} migration(s) applied` : 'database is up to date');
await db.close();
