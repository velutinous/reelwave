# Self-hosted deployment

This describes one reasonable production layout. Adapt it, but keep the properties: HTTPS everywhere, one app process and one worker process sharing a persistent database file, backups, and migrations run before traffic.

## Components

- **Reverse proxy** (Caddy or nginx) terminates TLS and forwards to the app on `127.0.0.1:3000`. Set `TRUST_PROXY=1` only if the proxy overwrites `X-Forwarded-For`.
- **App** (`node dist/server.js`), stateless apart from the database.
- **Worker** (`node dist/worker.js`), runs trend detection, feed refresh, reminders and token refresh.
- **Database**: a single SQLite file in a persistent volume (`DATABASE_PATH`). Both processes must see the same file on the same host.

## Steps

1. Create a host with Docker or Node 22.18+ and a persistent disk.
2. Create `.env` from `.env.example`. Set `NODE_ENV=production`, `BASE_URL=https://…`, `SESSION_SECRET` (`openssl rand -hex 32`), and `TOKEN_ENCRYPTION_KEY` (`openssl rand -base64 32`). Add Meta values only when you have completed `docs/META_SETUP.md`. The app refuses to start in production with missing or weak values.
3. Build and start: `docker compose up -d --build`. Migrations run automatically on start, and each is recorded once in `schema_migrations`.
4. Point DNS at the host and let the proxy obtain a certificate. Example Caddy site block:

   ```
   reelwave.example.com {
     encode zstd gzip
     reverse_proxy 127.0.0.1:3000
   }
   ```

5. Check: `curl -fsS https://reelwave.example.com/healthz`.
6. The health endpoint reports database status and whether Instagram is configured. It never reports secrets.

## Backups

- `npm run backup -- /app/data/backup-$(date +%F).sqlite` writes a consistent copy with `VACUUM INTO`. It is safe while the app and worker run (WAL mode).
- Run it from the app container (`docker compose exec app npm run backup -- …`) or copy the result out with `docker cp`.
- Keep encrypted, off-host copies. A backup contains stored Instagram tokens encrypted with `TOKEN_ENCRYPTION_KEY`. Store that key separately from the backup, or the backup cannot restore connections.
- Test a restore on a second host at least once.

## Migrations

- Add a new file in `src/db/migrations/` named with an increasing prefix (`002_...sql`). Never edit an applied migration.
- Take a backup, deploy, and watch the logs for the migration result.

## Operations

- Worker logs show job failures with attempt counts. Failed jobs stop after five attempts and keep the last error (redacted).
- Demo sandboxes expire after `DEMO_TTL_HOURS`. The worker deletes expired ones.
- Rotate `SESSION_SECRET` only when you accept that all sessions end.
- Rotating `TOKEN_ENCRYPTION_KEY` requires re-encrypting stored tokens first. There is no tool for that yet; plan for creators to reconnect.

## Not included

- Postgres, multi-host workers and object storage. Add them only when a single host is no longer enough.
- Web Push and email. Not implemented.
