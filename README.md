# Reelwave

Niche trend alerts, one-tap original Reel plans, and follower-conversion analytics for Instagram creators.

Open the phone view, see one timely opportunity for your niche, read the evidence, turn it into an original Reel, and check whether follows moved.

> **Status: first working slice.** The demo, alerts, plans, scheduling reminders, Reel import, analytics and the Instagram OAuth flow are implemented and tested. Real Instagram connection has **not** been exercised against live Meta (no credentials here). See [Known gaps](#known-gaps).

## Try it in two minutes (no keys, no paid APIs)

Requirements: Node.js 22.18 or newer. Docker is optional.

```bash
git clone https://github.com/velutinous/reelwave.git
cd reelwave
npm ci
npm test              # 76 tests: scoring, small samples, stale data, DST, CSV, OAuth, isolation, jobs, HTTP flows
npm start             # http://localhost:3000
```

Open http://localhost:3000 and tap **Try demo without signup**. The sample sandbox loads with synthetic data and a labelled SAMPLE banner. Nothing is sent to Instagram, and the sandbox expires after 24 hours (or use **Reset sandbox**).

Run the worker in a second terminal to exercise feed refresh and reminders:

```bash
npm run worker
```

With Docker:

```bash
cp .env.example .env   # optional for demo; required for production values
docker compose up --build
# web: http://localhost:3000   worker: runs in its own container
```

## Demo walkthrough (fictional data)

1. **Today:** the top opportunity is *failed attempts then the send*, rising 3.5× (10 → 35 uses per hour from three readings at two-hour intervals: 100, 120, 190). Three evidence blocks are kept apart: **On your page**, **Rising searches** and **Reels trends**. Only Reels trends can alert.
2. Tap **Make my Reel**. You get three first-second hooks, a timed shot list with a payoff and a loop, on-screen copy, a caption, one call to action, and a posting slot with the reasoning. Rewrite any part, edit the caption, or save.
3. **Schedule a reminder.** Reelwave only reminds you. You post in Instagram yourself and add the audio there. Download the `.ics` calendar from **Planner**.
4. **Reels:** follows per 1,000 reached, 7/30/90-day follower change against the previous period, breakouts, weak conversion, and one next experiment. Small accounts get a test plan until there is enough history.
5. **Trends:** watchlist include/exclude terms, mute, and when each source last worked.

## What is implemented

| Area | State |
| --- | --- |
| Demo sandbox per visitor (synthetic, resettable, expires, no network writes) | Done |
| Acceleration engine: pace per window, comparable windows, missing intervals, counter resets, tiny baselines, staleness, confidence, factors | Done, unit tested |
| Alerts with deduplication (second poll creates zero), per-trend cooldown, daily cap, threshold, muting, snooze, dismiss, feedback | Done, tested |
| Rising searches from Google Trends Trending Now RSS (attributed, linked, approximate buckets, 15-minute minimum refresh, stale detection) | Done, worker-driven |
| Reels trends from creator-confirmed observations (dated counts) | Done |
| Original Reel plan generator (deterministic, no keys), rewrite per part, caption editing, original SVG covers | Done |
| Planner: week view, schedule/reschedule/cancel, reminder jobs, `.ics` export, link a published Reel to its trend | Done (manual handoff only) |
| Reel metrics: manual entry, CSV template, import preview with row errors, duplicate handling, export with formula-injection protection | Done |
| Follower conversion: follows per 1,000 reached (denominators shown), 7/30/90-day windows vs previous period | Done |
| Durable SQLite job queue with dedupe keys, leases, exponential backoff, cancellation on deletion | Done |
| Instagram connection: authorisation URL, single-use session-bound state, denial, code exchange, long-lived token (AES-256-GCM), refresh job, disconnect, deauthorize and data-deletion callbacks with signed_request verification | Implemented and tested with mocked Meta responses only |
| Security: hashed session tokens, HttpOnly/SameSite cookies, CSRF tokens and Origin check, rate limits, CSP and security headers, bounded bodies, redacted logs, fail-closed production config | Done, tested |
| Web Push, email digest, quiet hours enforcement, external delivery | **Not implemented** (in-app only; see gaps) |
| Instagram media sync and Reel insights checkpoints (1h/6h/24h/72h/7d) | **Not implemented** (see gaps) |
| Gated official Reel publishing | **Not implemented, and not enabled.** Never posts |

## Architecture

```
browser ──HTTPS──▶ reverse proxy ──▶ app (node:http, server-rendered HTML, no client JS)
                                       │
                                       ├── SQLite (WAL) ◀── worker (same DB file, separate process)
                                       │                      └── Google Trends RSS (public, cached)
                                       └── Meta Graph / Instagram API (server-side only, OAuth)
```

- `src/core/`: pure logic (trend engine, time zones, CSV, metrics, idea generator, crypto). Heavily tested.
- `src/app/`: services with user-scoped data access (`store.ts`), alerts, plans, reels, feeds, Instagram flow, account lifecycle, job queue.
- `src/sources/`: Google Trends RSS adapter (safe parse, size caps, attribution).
- `src/instagram/meta.ts`: Instagram API with Instagram Login client (pinned version, redacted errors).
- `src/web/`: router, sessions, CSRF, rate limits, pages, charts, CSS.
- `src/worker/`: periodic enqueue and job execution.
- `src/db/migrations/`: plain SQL migrations applied in order.

Node's built-in `node:sqlite` and type stripping mean there are no native build steps. Migrations are plain SQL. Dependencies: TypeScript and `@types/node` only.

## Evidence rules (what the app will and will not say)

- **On your page:** your own measured Reels and labelled formats.
- **Rising searches:** Google Trends Trending Now items for your region, linked and attributed. Search interest is context. It never creates an Instagram trend or an alert.
- **Reels trends:** dated counts from you (pasted link plus counts, or a validated CSV). Alerts come only from here.
- Pace needs three readings at comparable intervals, at least 20 new uses in the latest window, and an earlier pace of at least 5 uses per hour before a multiple is shown.
- Stale latest readings (over 12 hours) and low-confidence evidence never alert.
- No invented growth percentages, no virality certainty, no countdowns.
- Instagram audio: there is no trending-audio API. Reelwave does not claim any sound is cleared for every account. To check audio, open the Reel in Instagram and use its audio/licensing options there.

## Sources and limitations

- **Google Trends Trending Now RSS** (`https://trends.google.com/trending/rss?geo=XX`): public, no key. Items carry an approximate traffic bucket (for example `200+`), stored as a lower bound. Cached at most every 15 minutes. Attribution and links are shown. Check the feed's terms before commercial use. The default region is GB, and it is editable.
- **Instagram Reel metrics:** from Meta's Instagram API with Instagram Login (business and creator accounts only, through the official OAuth flow), or from creator CSV import. Personal accounts are not supported by the API. Use the CSV path for them.
- **Licensed audio feeds:** not wired. The data model has no fabricated coverage.

## Configuration

See `.env.example`. Key points:

- `NODE_ENV=production` fails closed: `BASE_URL` must be https, `SESSION_SECRET` at least 32 characters, `TOKEN_ENCRYPTION_KEY` 32 bytes base64 and different from the session secret, and Meta credentials need the token key.
- Meta credentials are operator-only. Creators never bring keys.
- Without Meta credentials, the Connect Instagram page explains it is unconfigured. It is never simulated.

## Deployment (self-hosted)

See [docs/META_SETUP.md](docs/META_SETUP.md) for the Meta checklist and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for HTTPS, reverse proxy, persistence, backups and migrations.

Costs: the software is free. Hosting for a small instance is one small VM. Meta and Google Trends have no fees for the calls described here (check current terms). No paid AI is used.

## Troubleshooting

- **`ExperimentalWarning: SQLite`** on start: `node:sqlite` is still marked experimental in Node 22. Harmless; the start script suppresses the warning.
- **Startup says `TOKEN_ENCRYPTION_KEY is required`**: you set Meta credentials without a token key. Generate one with `openssl rand -base64 32`.
- **Connect Instagram says not configured**: `META_APP_ID` and `META_APP_SECRET` are not both set.
- **Alerts never appear for live accounts**: the worker must run (`npm run worker`) to fetch rising searches and detect trends on a schedule. You can also tap **Check again** on Today. Alerts need Reels trend readings, which you add from Trends.
- **Rate-limited (429)**: wait a minute. Limits are per client address.
- **`npm test` fails on node:sqlite**: use Node 22.18 or newer.

## Known gaps

1. **Live Meta verification is pending.** The OAuth flow is implemented against Meta's documented endpoints (authorize on `www.instagram.com`, token exchange on `api.instagram.com`, long-lived and refresh on `graph.instagram.com`, profile on `graph.instagram.com/v27.0`), and all of it is tested with mocked responses. It has not been exercised with a real Meta app or account. The deauthorize and data-deletion request formats should be checked against Meta's current callback documentation before relying on them.
2. **Media sync and insights checkpoints** (1h/6h/24h/72h/7d) are not implemented. Metrics come from CSV or manual entry only.
3. **Notifications:** in-app only. Web Push, email digest, quiet hours enforcement for external channels, and delivery receipts are not implemented. Quiet hours and daily cap are stored and the cap applies to alert creation.
4. **Publishing:** not implemented. Nothing posts to Instagram, and the publishing scope is only requested when `META_ENABLE_PUBLISHING=true`, which currently does nothing else.
5. **Database:** SQLite (WAL) rather than Postgres, to avoid extra infrastructure for the first slice. The schema is plain SQL and can be ported.
6. **Frontend:** server-rendered HTML with no client JavaScript, so there is no service worker or offline cache yet. The offline state is shown as a disconnected notice rather than a cached view.
7. **Live audio coverage:** not implemented. The app explains how to check audio inside Instagram.
8. **Tests:** no browser-driven end-to-end run is included yet. The HTTP flow test covers the demo, alert, plan, schedule, export, ownership, reset and deletion flows.

## Licence

No licence has been chosen yet. All rights reserved until the owner adds one.
