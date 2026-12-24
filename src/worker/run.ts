// Worker loop: enqueues periodic work with dedupe keys, then executes due jobs with leases, retries and backoff.
// Demo sandboxes never reach the network: poll_feeds runs only for the shared public feed.
import type { Db } from '../db/database.ts';
import { claimNext, completeJob, enqueue, failJob, type JobRow } from '../app/jobs.ts';
import { detectForUser } from '../app/alerts.ts';
import { deliverReminder } from '../app/plans.ts';
import { refreshGoogleTrends } from '../app/feeds.ts';
import { refreshExpiring } from '../app/instagram-flow.ts';
import { deleteAccount } from '../app/account.ts';
import type { Config } from '../config.ts';
import { log } from '../web/http.ts';
import type { FetchLike } from '../instagram/meta.ts';
import { HOUR } from '../core/time.ts';

export function schedulePeriodic(db: Db, now: number): void {
  const bucket15 = Math.floor(now / (15 * 60_000));
  const bucket30 = Math.floor(now / (30 * 60_000));
  const regions = db.prepare(`SELECT DISTINCT region FROM users WHERE mode = 'live'`).all() as Array<{ region: string }>;
  for (const r of regions) enqueue(db, { type: 'poll_feeds', dedupeKey: `poll:${r.region}:${bucket15}`, payload: { geo: r.region }, runAt: now, now });
  for (const u of db.prepare(`SELECT id FROM users WHERE mode = 'live'`).all() as Array<{ id: string }>) {
    enqueue(db, { type: 'detect_trends', dedupeKey: `detect:${u.id}:${bucket30}`, userId: u.id, runAt: now, now });
  }
  enqueue(db, { type: 'expire_demos', dedupeKey: `expire:${Math.floor(now / HOUR)}`, runAt: now, now });
}

export async function runJob(db: Db, config: Config, job: JobRow, now: number, f?: FetchLike): Promise<void> {
  switch (job.type) {
    case 'poll_feeds': {
      const geo = String((JSON.parse(job.payload_json) as { geo?: unknown }).geo ?? '');
      if (!/^[A-Z]{2}$/.test(geo)) throw new Error('invalid geo');
      const res = await refreshGoogleTrends(db, geo, now, f);
      if (res === 'error') throw new Error('feed fetch failed (transient)');
      return;
    }
    case 'detect_trends':
      detectForUser(db, job.user_id!, now);
      return;
    case 'send_reminder': {
      const planId = String((JSON.parse(job.payload_json) as { planId?: unknown }).planId ?? '');
      deliverReminder(db, job.user_id!, planId, now);
      return;
    }
    case 'expire_demos': {
      const expired = db.prepare(`SELECT id FROM users WHERE mode = 'demo' AND expires_at IS NOT NULL AND expires_at < ?`).all(now) as Array<{ id: string }>;
      for (const u of expired) deleteAccount(db, u.id, now);
      if (config.meta) await refreshExpiring(db, config.tokenKey!, now, f);
      return;
    }
  }
}

/** Drain due jobs once. Returns the number of jobs processed. Exported for tests. */
export async function tick(db: Db, config: Config, now: number, f?: FetchLike): Promise<number> {
  schedulePeriodic(db, now);
  let n = 0;
  for (;;) {
    const job = claimNext(db, now);
    if (!job) break;
    n++;
    try {
      await runJob(db, config, job, now, f);
      completeJob(db, job.id, now);
    } catch (e) {
      const outcome = failJob(db, job, e instanceof Error ? e.message : 'job failed', now);
      log(outcome === 'failed' ? 'error' : 'warn', 'job failed', { type: job.type, attempt: job.attempts, outcome });
    }
  }
  return n;
}
