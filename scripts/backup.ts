// Online, consistent backup using VACUUM INTO (safe while the app and worker are running in WAL mode).
// Usage: npm run backup -- /path/to/backup-2026-12-24.sqlite
import { existsSync } from 'node:fs';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/database.ts';

const target = process.argv[2];
if (!target || !target.endsWith('.sqlite') || target.includes("'")) {
  process.stderr.write('Usage: npm run backup -- <target>.sqlite\n');
  process.exit(2);
}
if (existsSync(target)) {
  process.stderr.write('Refusing to overwrite an existing file\n');
  process.exit(2);
}
const config = loadConfig(process.env);
const db = openDatabase(config.databasePath);
db.exec(`VACUUM INTO '${target}'`);
db.close();
process.stdout.write(`Backup written: ${target}\n`);
