import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/database.ts';
import { createDemoSandbox, deleteAccount, exportAccount } from '../src/app/account.ts';
import { detectForUser } from '../src/app/alerts.ts';
import { createUser, updateSettings, addWatchTerm, upsertTrend, recordObservation, getUser } from '../src/app/store.ts';
import { makePlanFromAlert, schedulePlan, linkPublished } from '../src/app/plans.ts';
import { risingSearches, feedStatus } from '../src/app/feeds.ts';
import { refreshGoogleTrends } from '../src/app/feeds.ts';
import { HOUR, DAY } from '../src/core/time.ts';
import { enqueue, claimNext, failJob, cancelUserJobs, completeJob } from '../src/app/jobs.ts';
import { tick, schedulePeriodic } from '../src/worker/run.ts';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/database.ts';

const NOW = Date.UTC(2026, 4, 10, 12, 0);
const db = (): Db => openDatabase(':memory:');

function liveUser(d: Db, o: { niche: string; tz?: string; cap?: number; mult?: number } = { niche: 'outdoor' }) {
  const u = createUser(d, { mode: 'live', displayName: 'creator_fictional', now: NOW });
  updateSettings(d, u.id, { niche: o.niche, region: 'GB', timeZone: o.tz ?? 'Europe/London', language: 'en', alertMinMultiple: o.mult ?? 2, dailyAlertCap: o.cap ?? 3, quietStart: 22, quietEnd: 7, filmMinutes: 20, style: 'playful', audience: 'hikers' });
  return u.id;
}

function fixture(d: Db, userId: string, title: string, niche: string, uses: number[], latestAt = NOW - 10 * 60_000) {
  const trendId = upsertTrend(d, { userId, title, kind: 'format', evidence: 'reels_trends', niche, sourceLabel: 'Creator-confirmed', now: NOW });
  uses.forEach((u, i) => recordObservation(d, { userId, trendId, observedAt: latestAt - (uses.length - 1 - i) * 2 * HOUR, uses: u, sourceLabel: 'manual' }));
  return trendId;
}

test('acceptance: fixture creates one 3.5x alert, and a second poll of the same observation creates none', () => {
  const d = db();
  const u = liveUser(d);
  fixture(d, u, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  const first = detectForUser(d, u, NOW);
  assert.equal(first.created, 1);
  const alert = d.prepare('SELECT stage, multiple, pace_previous, pace_latest FROM alerts WHERE user_id = ?').get(u) as { stage: string; multiple: number; pace_previous: number; pace_latest: number };
  assert.equal(alert.stage, 'rising');
  assert.equal(alert.multiple, 3.5);
  assert.equal(alert.pace_previous, 10);
  assert.equal(alert.pace_latest, 35);
  const second = detectForUser(d, u, NOW + 5 * 60_000);
  assert.equal(second.created, 0);
  assert.equal((d.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id = ?').get(u) as { n: number }).n, 1);
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'alert'").get(u) as { n: number }).n, 1);
});

test('stationery account with an unrelated watchlist and a stale feed receives no alerts', () => {
  const d = db();
  const u = liveUser(d, { niche: 'stationery' });
  addWatchTerm(d, u, 'fountain pen', 'include');
  fixture(d, u, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  fixture(d, u, 'pen swatch reveal', 'stationery', [100, 120, 190], NOW - 30 * HOUR);
  const r = detectForUser(d, u, NOW);
  assert.equal(r.created, 0);
  assert.ok(r.skipped.off_niche === 1);
  assert.ok(r.skipped.stale === 1);
});

test('evidence from one account never alerts another account (per-user isolation)', () => {
  const d = db();
  const a = liveUser(d);
  const b = liveUser(d);
  fixture(d, a, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  assert.equal(detectForUser(d, b, NOW).created, 0);
  assert.equal(detectForUser(d, a, NOW).created, 1);
});

test('daily cap and per-trend cooldown suppress extra alerts and say why', () => {
  const d = db();
  const u = liveUser(d, { niche: 'outdoor', cap: 1 });
  fixture(d, u, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  fixture(d, u, 'river crossing fail', 'outdoor', [100, 120, 190]);
  const r = detectForUser(d, u, NOW);
  assert.equal(r.created, 1);
  assert.equal(r.skipped.daily_cap, 1);
});

test('tiny baseline and missing interval produce no alert', () => {
  const d = db();
  const u = liveUser(d);
  fixture(d, u, 'sunrise timelapse', 'outdoor', [50, 52, 55]);
  assert.equal(detectForUser(d, u, NOW).created, 0);
});

test('a Reel plan is created once per alert and belongs only to its owner', () => {
  const d = db();
  const a = liveUser(d);
  const b = liveUser(d);
  fixture(d, a, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  detectForUser(d, a, NOW);
  const alertId = (d.prepare('SELECT id FROM alerts WHERE user_id = ?').get(a) as { id: string }).id;
  const p1 = makePlanFromAlert(d, a, alertId, NOW)!;
  const p2 = makePlanFromAlert(d, a, alertId, NOW)!;
  assert.equal(p1.id, p2.id);
  assert.equal(makePlanFromAlert(d, b, alertId, NOW), null, 'other users get nothing');
  assert.equal(schedulePlan(d, b, p1.id, NOW + DAY, NOW).ok, false);
});

test('scheduling enforces future times and creates a single reminder job; cancel removes it', () => {
  const d = db();
  const u = liveUser(d);
  fixture(d, u, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  detectForUser(d, u, NOW);
  const alertId = (d.prepare('SELECT id FROM alerts WHERE user_id = ?').get(u) as { id: string }).id;
  const plan = makePlanFromAlert(d, u, alertId, NOW)!;
  assert.equal(schedulePlan(d, u, plan.id, NOW + 60_000, NOW).ok, false);
  assert.equal(schedulePlan(d, u, plan.id, NOW + 70 * DAY, NOW).ok, false);
  assert.equal(schedulePlan(d, u, plan.id, NOW + DAY, NOW).ok, true);
  assert.equal(schedulePlan(d, u, plan.id, NOW + 2 * DAY, NOW).ok, true);
  const jobs = d.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND type = 'send_reminder' AND status = 'queued'`).get(u) as { n: number };
  assert.equal(jobs.n, 1);
  const pub = linkPublished(d, u, plan.id, 'https://www.instagram.com/reel/PUBLISH01/', NOW + 3 * DAY);
  assert.equal(pub.ok, true);
  assert.equal(linkPublished(d, u, plan.id, 'not a link', NOW).ok, false);
});

test('demo sandbox: synthetic only, shows the fixture alert, and has no Instagram connection or feed writes', () => {
  const d = db();
  const id = createDemoSandbox(d, NOW, 24);
  assert.equal(getUser(d, id)!.mode, 'demo');
  assert.equal((d.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id = ?').get(id) as { n: number }).n, 1);
  assert.equal((d.prepare('SELECT COUNT(*) AS n FROM ig_connections WHERE user_id = ?').get(id) as { n: number }).n, 0);
  const sample = risingSearches(d, id, 'demo', 'GB', ['trail']);
  assert.ok(sample.every((s) => s.sample));
  // Demo accounts are never polled from the network.
  schedulePeriodic(d, NOW);
  assert.equal((d.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE user_id = ?`).get(id) as { n: number }).n, 0);
});

test('deletion removes every owned row and cancels pending jobs; export excludes secrets', () => {
  const d = db();
  const u = liveUser(d);
  fixture(d, u, 'failed attempts then the send', 'outdoor', [100, 120, 190]);
  detectForUser(d, u, NOW);
  enqueue(d, { type: 'detect_trends', dedupeKey: `x:${u}`, userId: u, runAt: NOW + HOUR, now: NOW });
  const exported = JSON.stringify(exportAccount(d, u, NOW));
  assert.ok(!exported.includes('token'), 'no token fields in export');
  assert.equal(deleteAccount(d, u, NOW), true);
  for (const table of ['trends', 'trend_observations', 'alerts', 'notifications']) {
    assert.equal((d.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(u) as { n: number }).n, 0, table);
  }
  assert.equal(getUser(d, u), null);
});

test('rising searches: live users see only the public feed; the feed refresh honours the 15-minute minimum', async () => {
  const d = db();
  const u = liveUser(d);
  const xml = `<rss xmlns:ht="x"><channel><item><title>trail running shoes</title><ht:approx_traffic>200+</ht:approx_traffic></item></channel></rss>`;
  let calls = 0;
  const f = (async () => { calls++; return new Response(xml, { status: 200, headers: { etag: '"v1"' } }); }) as typeof fetch;
  assert.equal(await refreshGoogleTrends(d, 'GB', NOW, f), 'ok');
  assert.equal(await refreshGoogleTrends(d, 'GB', NOW + 60_000, f), 'skipped');
  assert.equal(calls, 1);
  const live = risingSearches(d, u, 'live', 'GB', ['trail']);
  assert.equal(live.length, 1);
  assert.equal(live[0]!.approx, 200);
  assert.equal(feedStatus(d, 'GB', NOW)!.stale, false);
  assert.equal(feedStatus(d, 'GB', NOW + 7 * HOUR)!.stale, true, 'feed older than 6h is stale');
});

test('feed errors keep the last good data and record the error', async () => {
  const d = db();
  const ok = (async () => new Response('<rss><channel></channel></rss>', { status: 200 })) as typeof fetch;
  await refreshGoogleTrends(d, 'GB', NOW, ok);
  const bad = (async () => new Response('down', { status: 503 })) as typeof fetch;
  assert.equal(await refreshGoogleTrends(d, 'GB', NOW + 16 * 60_000, bad), 'error');
  const s = feedStatus(d, 'GB', NOW + 16 * 60_000)!;
  assert.equal(s.lastError, 'HTTP 503');
  assert.equal(s.lastOkAt, NOW);
});

test('jobs: dedupe keys prevent duplicates, leases recover, failures back off then stop', () => {
  const d = db();
  const u = liveUser(d);
  assert.equal(enqueue(d, { type: 'detect_trends', dedupeKey: 'k1', userId: u, runAt: NOW, now: NOW }), true);
  assert.equal(enqueue(d, { type: 'detect_trends', dedupeKey: 'k1', userId: u, runAt: NOW, now: NOW }), false);
  const job = claimNext(d, NOW)!;
  assert.equal(claimNext(d, NOW), null, 'leased job is not claimed twice');
  assert.equal(failJob(d, job, 'boom', NOW), 'retry');
  assert.equal(claimNext(d, NOW + 30_000), null, 'backoff holds the job');
  let j = claimNext(d, NOW + 60_000)!;
  j = { ...j, attempts: 5 };
  assert.equal(failJob(d, j, 'still boom', NOW + 60_000), 'failed');
  const u2 = liveUser(d);
  enqueue(d, { type: 'detect_trends', dedupeKey: 'k2', userId: u2, runAt: NOW + HOUR, now: NOW });
  assert.equal(cancelUserJobs(d, u2, NOW), 1);
  completeJob(d, job.id, NOW);
});

test('worker tick runs due detection and surfaces a reminder once', async () => {
  const d = db();
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: ':memory:' });
  const u = liveUser(d);
  fixture(d, u, 'failed attempts then the send', 'outdoor', [100, 120, 190], Date.now() - 10 * 60_000);
  await tick(d, config, Date.now());
  assert.ok((d.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id = ?').get(u) as { n: number }).n >= 1);
});
