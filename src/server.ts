// HTTP server entry point. Fails closed on production misconfiguration (see config.ts).
import { createServer } from 'node:http';
import { loadConfig, ConfigError } from './config.ts';
import { openDatabase } from './db/database.ts';
import { createHandler, log } from './web/http.ts';
import './web/routes.ts';

let config;
try {
  config = loadConfig(process.env);
} catch (e) {
  if (e instanceof ConfigError) {
    process.stderr.write(`Configuration error: ${e.message}\n`);
    process.exit(1);
  }
  throw e;
}

const db = openDatabase(config.databasePath);
const server = createServer(createHandler(config, db));
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.listen(config.port, () => {
  log('info', 'reelwave listening', { port: config.port, env: config.env, instagram: config.meta ? 'configured' : 'not_configured' });
});

const shutdown = () => {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5_000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
