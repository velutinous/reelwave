// Shared public feed cache. One row per source/geo, refreshed by the worker at most every 15 minutes.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';
import { fetchTrendsFeed, feedUrl, TRENDS_FEED_MIN_INTERVAL_MS } from '../sources/google-trends.ts';
import type { FetchLike } from '../instagram/meta.ts';

export const STALE_FEED_MS = 6 * 3_600_000;

export async function refreshGoogleTrends(db: Db, geo: string, now: number, f?: FetchLike): Promise<'ok' | 'skipped' | 'not_modified' | 'error'> {
  let src = db.prepare(`SELECT * FROM feed_sources WHERE kind = 'google_trends_rss' AND geo = ?`).get(geo) as { id: string; etag: string | null; last_attempt_at: number | null } | undefined;
  if (!src) {
    const id = randomUUID();
    db.prepare(`INSERT INTO feed_sources (id, kind, geo, url) VALUES (?, 'google_trends_rss', ?, ?)`).run(id, geo, feedUrl(geo));
    src = { id, etag: null, last_attempt_at: null };
  }
  if (src.last_attempt_at !== null && now - src.last_attempt_at < TRENDS_FEED_MIN_INTERVAL_MS) return 'skipped';
  db.prepare('UPDATE feed_sources SET last_attempt_at = ? WHERE id = ?').run(now, src.id);
  const res = await fetchTrendsFeed(geo, { fetch: f, etag: src.etag });
  if (res.status === 'not_modified') {
    db.prepare('UPDATE feed_sources SET last_ok_at = ?, last_error = NULL WHERE id = ?').run(now, src.id);
    return 'not_modified';
  }
  if (res.status === 'error') {
    db.prepare('UPDATE feed_sources SET last_error = ? WHERE id = ?').run(res.error, src.id);
    return 'error';
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM feed_items WHERE source_id = ? AND user_id IS NULL').run(src.id);
    for (const it of res.items) {
      db.prepare(`INSERT INTO feed_items (id, source_id, user_id, title, approx_traffic_lower_bound, url, published_at, seen_at, is_sample)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 0)`).run(randomUUID(), src.id, it.title, it.approxTrafficLowerBound, it.url, it.publishedAt, now);
    }
    db.prepare('UPDATE feed_sources SET etag = ?, last_ok_at = ?, last_error = NULL, item_count = ? WHERE id = ?').run(res.etag, now, res.items.length, src.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return 'ok';
}

export type FeedStatus = { geo: string; lastOkAt: number | null; lastError: string | null; itemCount: number; stale: boolean };

export function feedStatus(db: Db, geo: string, now: number): FeedStatus | null {
  const r = db.prepare(`SELECT geo, last_ok_at, last_error, item_count FROM feed_sources WHERE kind = 'google_trends_rss' AND geo = ?`).get(geo) as { geo: string; last_ok_at: number | null; last_error: string | null; item_count: number } | undefined;
  if (!r) return null;
  return { geo: r.geo, lastOkAt: r.last_ok_at, lastError: r.last_error, itemCount: r.item_count, stale: r.last_ok_at === null || now - r.last_ok_at > STALE_FEED_MS };
}

export type SearchItem = { title: string; approx: number | null; url: string | null; geo: string; sample: boolean };

/** Rising-search context for one account. Live accounts see the shared public feed; sandboxes see only sample rows. */
export function risingSearches(db: Db, userId: string, mode: 'demo' | 'live', geo: string, terms: string[]): SearchItem[] {
  const rows = mode === 'demo'
    ? db.prepare(`SELECT fi.title, fi.approx_traffic_lower_bound AS approx, fi.url FROM feed_items fi WHERE fi.user_id = ? AND fi.is_sample = 1`).all(userId) as Array<{ title: string; approx: number | null; url: string | null }>
    : db.prepare(`SELECT fi.title, fi.approx_traffic_lower_bound AS approx, fi.url FROM feed_items fi JOIN feed_sources fs ON fs.id = fi.source_id
        WHERE fi.user_id IS NULL AND fs.geo = ? ORDER BY fi.seen_at DESC, fi.approx_traffic_lower_bound DESC LIMIT 100`).all(geo) as Array<{ title: string; approx: number | null; url: string | null }>;
  const lower = terms.map((t) => t.toLowerCase());
  const matched = lower.length === 0 ? rows : rows.filter((r) => lower.some((t) => r.title.toLowerCase().includes(t)));
  return matched.slice(0, 8).map((r) => ({ title: r.title, approx: r.approx, url: r.url, geo, sample: mode === 'demo' }));
}
