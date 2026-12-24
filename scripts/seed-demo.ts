// Creates one fresh synthetic sample sandbox in the configured database and prints its id.
// Usage: npm run demo:reset  (uses DATABASE_PATH, default data/reelwave.sqlite)
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/database.ts';
import { createDemoSandbox } from '../src/app/account.ts';
import { tick } from '../src/worker/run.ts';

const config = loadConfig(process.env);
const db = openDatabase(config.databasePath);
const id = createDemoSandbox(db, Date.now(), config.demoTtlHours);
await tick(db, config, Date.now());
process.stdout.write(`Sample sandbox created (synthetic data only): ${id}\n`);
db.close();
