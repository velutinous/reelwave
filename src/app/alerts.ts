// Trend detection for one account: evaluates creator-confirmed observations, applies thresholds, caps and cooldowns,
// then writes deduplicated alerts. Rising-search items are context only and never create alerts.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';
import { evaluateTrend, scoreOpportunity, type Verdict } from '../core/trends.ts';
import { HOUR, localDayStart } from '../core/time.ts';
import { matchesTerm } from '../core/text.ts';
import { getUser, listWatchTerms, observationsFor, trendsFor, notify, reelsFor } from './store.ts';
import { median, per1k } from '../core/metrics.ts';

export const ALERT_COOLDOWN_MS = 24 * HOUR;

export type DetectResult = { created: number; skipped: Record<string, number>; alertIds: string[] };

export function detectForUser(db: Db, userId: string, now: number): DetectResult {
  const user = getUser(db, userId);
  const result: DetectResult = { created: 0, skipped: {}, alertIds: [] };
  if (!user) return result;
  const skip = (reason: string) => { result.skipped[reason] = (result.skipped[reason] ?? 0) + 1; };
  const terms = listWatchTerms(db, userId);
  const includes = terms.filter((t) => t.kind === 'include').map((t) => t.term);
  const excludes = terms.filter((t) => t.kind === 'exclude').map((t) => t.term);
  const reels = reelsFor(db, userId);
  const candidates: Array<{ trendId: string; title: string; verdict: Verdict; score: number; factors: ReturnType<typeof scoreOpportunity>['factors'] }> = [];

  for (const trend of trendsFor(db, userId)) {
    if (trend.evidence !== 'reels_trends') continue;
    if (trend.muted) { skip('muted'); continue; }
    if (excludes.some((e) => matchesTerm(trend.title, e))) { skip('excluded'); continue; }
    const nicheMatch = trend.niche === user.niche ? 1 : includes.some((i) => matchesTerm(trend.title, i)) ? 0.4 : 0;
    if (nicheMatch === 0) { skip('off_niche'); continue; }
    const pts = observationsFor(db, userId, trend.id).map((o) => ({ at: o.observed_at, uses: o.uses }));
    const verdict = evaluateTrend(pts, { now });
    if (verdict.status === 'stale') { skip('stale'); continue; }
    if (verdict.status !== 'measured' || !verdict.stage || verdict.multiple === null) { skip('insufficient'); continue; }
    if (verdict.stage !== 'rising' && verdict.stage !== 'emerging') { skip('not_accelerating'); continue; }
    if (verdict.multiple < user.alert_min_multiple) { skip('below_threshold'); continue; }
    if (verdict.confidence === 'low') { skip('low_confidence'); continue; }
    const formatReels = reels.filter((r) => r.format === trend.title).map((r) => per1k(r.follows, r.reach)).filter((x): x is number => x !== null);
    const allRates = reels.map((r) => per1k(r.follows, r.reach)).filter((x): x is number => x !== null);
    const historyFit = formatReels.length && allRates.length ? (median(formatReels)! >= (median(allRates) ?? 0) ? 1 : 0) : null;
    const hoursSinceLatest = (now - (verdict.latestObservedAt ?? now)) / HOUR;
    const { score, factors } = scoreOpportunity({ nicheMatch: nicheMatch as 0 | 0.4 | 1, multiple: verdict.multiple, hoursSinceLatest, historyFit });
    candidates.push({ trendId: trend.id, title: trend.title, verdict, score, factors });
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const c of candidates) {
    const v = c.verdict;
    const dedupeKey = `trend:${c.trendId}:${v.stage}:${v.latestObservedAt}`;
    const cooled = db.prepare('SELECT 1 FROM alerts WHERE user_id = ? AND trend_id = ? AND created_at > ?').get(userId, c.trendId, now - ALERT_COOLDOWN_MS);
    if (cooled) { skip('cooldown'); continue; }
    const dayStart = localDayStart(now, user.time_zone);
    const today = (db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id = ? AND created_at >= ?').get(userId, dayStart) as { n: number }).n;
    if (today >= user.daily_alert_cap) { skip('daily_cap'); continue; }
    const id = randomUUID();
    const r = db.prepare(`INSERT OR IGNORE INTO alerts (id, user_id, trend_id, dedupe_key, stage, pace_previous, pace_latest, multiple, window_hours,
      latest_observed_at, recheck_at, score, confidence, factors_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, userId, c.trendId, dedupeKey, v.stage, v.previous!.perHour, v.latest!.perHour, v.multiple!, v.latest!.hours,
      v.latestObservedAt!, v.recheckAt!, c.score, v.confidence, JSON.stringify(c.factors), now,
    );
    if (Number(r.changes) === 1) {
      result.created++;
      result.alertIds.push(id);
      notify(db, { userId, dedupeKey: `alert:${id}`, kind: 'alert', title: `${c.title} is accelerating`, body: `${v.multiple}× pace`, link: `/alerts/${id}`, now });
    } else skip('duplicate');
  }
  return result;
}
