// Worker process entry point. Runs alongside the web server and shares the SQLite file (WAL mode).
import { loadConfig, ConfigError } from './config.ts';
import { openDatabase } from './db/database.ts';
import { tick } from './worker/run.ts';
import { log } from './web/http.ts';

let config;
try {
  config = loadConfig(process.env);
} catch (e) {
  if (e instanceof ConfigError) { process.stderr.write(`Configuration error: ${e.message}\n`); process.exit(1); }
  throw e;
}
const db = openDatabase(config.databasePath);
const once = process.argv.includes('--once');
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

async function loop(): Promise<void> {
  log('info', 'worker started', { once });
  do {
    const n = await tick(db, config!, Date.now());
    if (n) log('info', 'worker tick', { jobs: n });
    if (once) break;
    await new Promise((r) => setTimeout(r, 15_000));
  } while (!stopping);
  db.close();
  log('info', 'worker stopped');
}
void loop();
