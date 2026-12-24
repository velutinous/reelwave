// Durable job queue in SQLite. Dedupe keys make enqueueing idempotent; leases recover work from crashed workers.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';

export type JobType = 'poll_feeds' | 'detect_trends' | 'send_reminder' | 'expire_demos';
export type JobRow = { id: string; type: JobType; user_id: string | null; payload_json: string; attempts: number; max_attempts: number };

export function enqueue(db: Db, o: { type: JobType; dedupeKey: string; userId?: string | null; payload?: unknown; runAt: number; now: number }): boolean {
  const r = db.prepare(
    `INSERT OR IGNORE INTO jobs (id, type, user_id, payload_json, dedupe_key, status, attempts, max_attempts, run_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'queued', 0, 5, ?, ?, ?)`,
  ).run(randomUUID(), o.type, o.userId ?? null, JSON.stringify(o.payload ?? {}), o.dedupeKey, o.runAt, o.now, o.now);
  return Number(r.changes) === 1;
}

/** Claim the next due job with a 60-second lease. */
export function claimNext(db: Db, now: number): JobRow | null {
  const row = db.prepare(
    `SELECT id, type, user_id, payload_json, attempts, max_attempts FROM jobs
     WHERE (status = 'queued' AND run_at <= ?) OR (status = 'running' AND locked_until < ?)
     ORDER BY run_at LIMIT 1`,
  ).get(now, now) as JobRow | undefined;
  if (!row) return null;
  const r = db.prepare(`UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_until = ?, updated_at = ? WHERE id = ? AND (status = 'queued' OR status = 'running')`)
    .run(now + 60_000, now, row.id);
  return Number(r.changes) === 1 ? { ...row, attempts: row.attempts + 1 } : null;
}

export function completeJob(db: Db, id: string, now: number): void {
  db.prepare(`UPDATE jobs SET status = 'done', locked_until = NULL, updated_at = ? WHERE id = ?`).run(now, id);
}

/** Transient failures retry with exponential backoff (1, 2, 4, 8 minutes); permanent after max attempts. */
export function failJob(db: Db, job: JobRow, error: string, now: number): 'retry' | 'failed' {
  const exhausted = job.attempts >= job.max_attempts;
  const safe = error.slice(0, 300);
  if (exhausted) {
    db.prepare(`UPDATE jobs SET status = 'failed', last_error = ?, locked_until = NULL, updated_at = ? WHERE id = ?`).run(safe, now, job.id);
    return 'failed';
  }
  const delay = 60_000 * 2 ** (job.attempts - 1);
  db.prepare(`UPDATE jobs SET status = 'queued', last_error = ?, run_at = ?, locked_until = NULL, updated_at = ? WHERE id = ?`).run(safe, now + delay, now, job.id);
  return 'retry';
}

export function cancelUserJobs(db: Db, userId: string, now: number): number {
  const r = db.prepare(`UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE user_id = ? AND status IN ('queued', 'running')`).run(now, userId);
  return Number(r.changes);
}
