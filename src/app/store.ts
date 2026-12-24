// Data access. Every user-owned query is scoped by user_id; callers pass the authenticated user id, never a row id alone.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';

export type UserRow = {
  id: string; mode: 'demo' | 'live'; display_name: string; niche: string; region: string; language: string; time_zone: string;
  alert_min_multiple: number; daily_alert_cap: number; quiet_start: number; quiet_end: number; film_minutes: number;
  style: string; audience: string; expires_at: number | null; created_at: number;
};

export function getUser(db: Db, id: string): UserRow | null {
  return (db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
}

export function createUser(db: Db, o: { mode: 'demo' | 'live'; displayName: string; now: number; expiresAt?: number | null }): UserRow {
  const id = randomUUID();
  db.prepare(`INSERT INTO users (id, mode, display_name, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(id, o.mode, o.displayName, o.expiresAt ?? null, o.now);
  return getUser(db, id)!;
}

export type SettingsInput = {
  niche: string; region: string; timeZone: string; language: string; alertMinMultiple: number; dailyAlertCap: number;
  quietStart: number; quietEnd: number; filmMinutes: number; style: string; audience: string;
};

export function updateSettings(db: Db, userId: string, s: SettingsInput): void {
  db.prepare(`UPDATE users SET niche = ?, region = ?, time_zone = ?, language = ?, alert_min_multiple = ?, daily_alert_cap = ?,
    quiet_start = ?, quiet_end = ?, film_minutes = ?, style = ?, audience = ? WHERE id = ?`)
    .run(s.niche, s.region, s.timeZone, s.language, s.alertMinMultiple, s.dailyAlertCap, s.quietStart, s.quietEnd,
      s.filmMinutes, s.style, s.audience, userId);
}

export function listWatchTerms(db: Db, userId: string): Array<{ id: string; term: string; kind: 'include' | 'exclude' }> {
  return db.prepare('SELECT id, term, kind FROM watch_terms WHERE user_id = ? ORDER BY kind, term').all(userId) as never;
}

export function addWatchTerm(db: Db, userId: string, term: string, kind: 'include' | 'exclude'): void {
  db.prepare('INSERT OR IGNORE INTO watch_terms (id, user_id, term, kind) VALUES (?, ?, ?, ?)').run(randomUUID(), userId, term, kind);
}

export function removeWatchTerm(db: Db, userId: string, termId: string): void {
  db.prepare('DELETE FROM watch_terms WHERE id = ? AND user_id = ?').run(termId, userId);
}

export function upsertTrend(db: Db, o: { userId: string; title: string; kind: string; evidence: 'on_page' | 'rising_searches' | 'reels_trends'; niche: string; sourceLabel: string; now: number }): string {
  const existing = db.prepare('SELECT id FROM trends WHERE user_id = ? AND title = ? AND kind = ? AND evidence = ?').get(o.userId, o.title, o.kind, o.evidence) as { id: string } | undefined;
  if (existing) return existing.id;
  const id = randomUUID();
  db.prepare(`INSERT INTO trends (id, user_id, title, kind, evidence, niche, source_label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, o.userId, o.title, o.kind, o.evidence, o.niche, o.sourceLabel, o.now);
  return id;
}

export function recordObservation(db: Db, o: { userId: string; trendId: string; observedAt: number; uses: number; sourceLabel: string }): boolean {
  const owned = db.prepare('SELECT 1 FROM trends WHERE id = ? AND user_id = ?').get(o.trendId, o.userId);
  if (!owned) throw new Error('trend not found');
  const r = db.prepare(`INSERT OR IGNORE INTO trend_observations (id, user_id, trend_id, observed_at, uses, source_label) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), o.userId, o.trendId, o.observedAt, o.uses, o.sourceLabel);
  return Number(r.changes) === 1;
}

export function observationsFor(db: Db, userId: string, trendId: string): Array<{ observed_at: number; uses: number }> {
  return db.prepare('SELECT observed_at, uses FROM trend_observations WHERE user_id = ? AND trend_id = ? ORDER BY observed_at').all(userId, trendId) as never;
}

export function trendsFor(db: Db, userId: string): Array<{ id: string; title: string; kind: string; evidence: string; niche: string; source_label: string; muted: number }> {
  return db.prepare('SELECT id, title, kind, evidence, niche, source_label, muted FROM trends WHERE user_id = ? ORDER BY created_at').all(userId) as never;
}

export function setTrendMuted(db: Db, userId: string, trendId: string, muted: boolean): void {
  db.prepare('UPDATE trends SET muted = ? WHERE id = ? AND user_id = ?').run(muted ? 1 : 0, trendId, userId);
}

export function insertReel(db: Db, userId: string, r: {
  permalink: string; format: string; publishedAt: number; source: 'manual' | 'csv' | 'sample';
  views: number | null; reach: number | null; shares: number | null; saves: number | null; follows: number | null; watchSeconds: number | null; now: number; trendId?: string | null;
}): 'inserted' | 'updated' {
  const existing = db.prepare('SELECT id FROM reels WHERE user_id = ? AND permalink = ?').get(userId, r.permalink) as { id: string } | undefined;
  if (existing) {
    db.prepare(`UPDATE reels SET format = ?, published_at = ?, views = ?, reach = ?, shares = ?, saves = ?, follows = ?, watch_seconds = ? WHERE id = ? AND user_id = ?`)
      .run(r.format, r.publishedAt, r.views, r.reach, r.shares, r.saves, r.follows, r.watchSeconds, existing.id, userId);
    return 'updated';
  }
  db.prepare(`INSERT INTO reels (id, user_id, permalink, format, published_at, source, views, reach, shares, saves, follows, watch_seconds, trend_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), userId, r.permalink, r.format, r.publishedAt, r.source, r.views, r.reach, r.shares, r.saves, r.follows, r.watchSeconds, r.trendId ?? null, r.now);
  return 'inserted';
}

export type ReelRowDb = { id: string; permalink: string; format: string; published_at: number; source: string; views: number | null; reach: number | null; shares: number | null; saves: number | null; follows: number | null; watch_seconds: number | null; trend_id: string | null };

export function reelsFor(db: Db, userId: string): ReelRowDb[] {
  return db.prepare('SELECT * FROM reels WHERE user_id = ? ORDER BY published_at DESC').all(userId) as never;
}

export function reelFor(db: Db, userId: string, reelId: string): ReelRowDb | null {
  return (db.prepare('SELECT * FROM reels WHERE id = ? AND user_id = ?').get(reelId, userId) as ReelRowDb | undefined) ?? null;
}

export function recordFollowers(db: Db, userId: string, at: number, followers: number): void {
  db.prepare('INSERT OR REPLACE INTO follower_snapshots (user_id, captured_at, followers) VALUES (?, ?, ?)').run(userId, at, followers);
}

export function followerSeries(db: Db, userId: string): Array<{ at: number; followers: number }> {
  return (db.prepare('SELECT captured_at AS at, followers FROM follower_snapshots WHERE user_id = ? ORDER BY captured_at').all(userId) as never);
}

export function notify(db: Db, o: { userId: string; dedupeKey: string; kind: 'alert' | 'reminder' | 'system'; title: string; body: string; link: string; now: number; status?: 'delivered' | 'queued' }): boolean {
  const r = db.prepare(`INSERT OR IGNORE INTO notifications (id, user_id, dedupe_key, kind, title, body, link, channel, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'in_app', ?, ?)`).run(randomUUID(), o.userId, o.dedupeKey, o.kind, o.title, o.body, o.link, o.status ?? 'delivered', o.now);
  return Number(r.changes) === 1;
}

export function notificationsFor(db: Db, userId: string, limit = 20): Array<{ id: string; title: string; body: string; link: string; created_at: number; read_at: number | null }> {
  return db.prepare('SELECT id, title, body, link, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit) as never;
}
