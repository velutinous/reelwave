// Account lifecycle: sandbox seeding (synthetic data only), deletion with job cancellation, and export without secrets.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';
import { createUser, getUser, updateSettings, addWatchTerm, upsertTrend, recordObservation, insertReel, recordFollowers, reelsFor, trendsFor, observationsFor, listWatchTerms } from './store.ts';
import { cancelUserJobs } from './jobs.ts';
import { detectForUser } from './alerts.ts';
import { HOUR, DAY } from '../core/time.ts';
import { listPlans } from './plans.ts';

export const DEMO_NAME = 'Sam (fictional demo creator)';

/** Creates an isolated, resettable sample sandbox. It contains only synthetic data and never touches the network. */
export function createDemoSandbox(db: Db, now: number, ttlHours: number): string {
  const user = createUser(db, { mode: 'demo', displayName: DEMO_NAME, now, expiresAt: now + ttlHours * HOUR });
  updateSettings(db, user.id, {
    niche: 'outdoor', region: 'GB', timeZone: 'Europe/London', language: 'en', alertMinMultiple: 2, dailyAlertCap: 3,
    quietStart: 22, quietEnd: 7, filmMinutes: 20, style: 'playful', audience: 'hikers and trail runners',
  });
  addWatchTerm(db, user.id, 'trail', 'include');
  addWatchTerm(db, user.id, 'hiking', 'include');
  addWatchTerm(db, user.id, 'gear', 'include');
  addWatchTerm(db, user.id, 'giveaway', 'exclude');

  const T = now - 10 * 60_000; // latest reading, 10 minutes ago
  const series = (id: string, title: string, kind: string, niche: string, points: number[]) => {
    const trendId = upsertTrend(db, { userId: user.id, title, kind, evidence: 'reels_trends', niche, sourceLabel: 'SAMPLE: creator-confirmed observations (synthetic)', now });
    points.forEach((uses, i) => {
      recordObservation(db, { userId: user.id, trendId, observedAt: T - (points.length - 1 - i) * 2 * HOUR, uses, sourceLabel: 'SAMPLE (synthetic)' });
    });
    return trendId;
  };
  // Acceptance fixture: 100, 120, 190 uses at equal 2-hour intervals => 10/h then 35/h = 3.5x.
  series('a', 'failed attempts then the send', 'format', 'outdoor', [100, 120, 190]);
  series('b', 'trail sunrise timelapse', 'format', 'outdoor', [50, 52, 55]); // tiny baseline: no multiple
  series('c', 'pack weight challenge', 'challenge', 'outdoor', [200, 280, 300]); // cooling
  const stale = upsertTrend(db, { userId: user.id, title: 'gear cleaning routine', kind: 'topic', evidence: 'reels_trends', niche: 'outdoor', sourceLabel: 'SAMPLE (synthetic)', now });
  [28, 24, 20].forEach((h, i) => recordObservation(db, { userId: user.id, trendId: stale, observedAt: now - h * HOUR, uses: 40 + i * 30, sourceLabel: 'SAMPLE (synthetic)' }));
  upsertTrend(db, { userId: user.id, title: 'stone skipping', kind: 'topic', evidence: 'on_page', niche: 'outdoor', sourceLabel: 'SAMPLE (your synthetic page)', now });

  const reels: Array<[string, string, number, number, number, number, number, number]> = [
    // [id, format, daysAgo, views, reach, shares, saves, follows]
    ['SAMPLE-R01', 'failed attempts then the send', 3, 9800, 6100, 210, 340, 62],
    ['SAMPLE-R02', 'gear check', 6, 2100, 1700, 18, 45, 4],
    ['SAMPLE-R03', 'failed attempts then the send', 9, 4300, 2900, 96, 120, 21],
    ['SAMPLE-R04', 'sunrise walk', 12, 1200, 1000, 6, 20, 1],
    ['SAMPLE-R05', 'gear check', 15, 1900, 1500, 12, 30, 3],
    ['SAMPLE-R06', 'pack talk', 19, 2600, 1800, 40, 61, 9],
  ];
  for (const [ref, format, days, views, reach, shares, saves, follows] of reels) {
    insertReel(db, user.id, { permalink: `https://www.instagram.com/reel/${ref}/`, format, publishedAt: now - days * DAY, source: 'sample', views, reach, shares, saves, follows, watchSeconds: 9.5, now });
  }
  for (let d = 90; d >= 0; d -= 3) {
    recordFollowers(db, user.id, now - d * DAY, 1200 + Math.round((90 - d) * 2.2));
  }
  db.prepare(`INSERT INTO feed_sources (id, kind, geo, url, last_ok_at, item_count) VALUES (?, 'google_trends_rss', 'SAMPLE', 'sample://synthetic-demo', ?, 3)
    ON CONFLICT(kind, geo) DO NOTHING`).run(randomUUID(), now);
  const sampleSource = db.prepare(`SELECT id FROM feed_sources WHERE kind = 'google_trends_rss' AND geo = 'SAMPLE'`).get() as { id: string };
  for (const [title, approx] of [['trail running shoes', 200], ['hiking boots review', 100], ['sunrise hike timelapse', 50]] as const) {
    db.prepare(`INSERT INTO feed_items (id, source_id, user_id, title, approx_traffic_lower_bound, url, seen_at, is_sample) VALUES (?, ?, ?, ?, ?, NULL, ?, 1)`)
      .run(randomUUID(), sampleSource.id, user.id, title, approx, now);
  }
  detectForUser(db, user.id, now);
  return user.id;
}

export function deleteAccount(db: Db, userId: string, now: number): boolean {
  if (!getUser(db, userId)) return false;
  cancelUserJobs(db, userId, now);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId); // cascades to every owned table, tokens included
  return true;
}

export function exportAccount(db: Db, userId: string, now: number): Record<string, unknown> | null {
  const user = getUser(db, userId);
  if (!user) return null;
  const { expires_at: _e, ...settings } = user;
  return {
    exportedAt: new Date(now).toISOString(),
    settings,
    watchTerms: listWatchTerms(db, userId),
    trends: trendsFor(db, userId).map((t) => ({ ...t, observations: observationsFor(db, userId, t.id) })),
    reels: reelsFor(db, userId),
    alerts: db.prepare('SELECT id, trend_id, stage, multiple, score, confidence, state, created_at FROM alerts WHERE user_id = ?').all(userId),
    plans: listPlans(db, userId),
    followerSnapshots: db.prepare('SELECT captured_at, followers FROM follower_snapshots WHERE user_id = ? ORDER BY captured_at').all(userId),
    // Instagram token material and ciphertext are deliberately excluded.
    instagram: db.prepare('SELECT username, account_type, status, connected_at FROM ig_connections WHERE user_id = ?').get(userId) ?? null,
  };
}
