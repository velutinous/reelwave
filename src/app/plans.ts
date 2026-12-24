// Plans turn an alert into an original Reel plan, handle scheduling (manual handoff by default), and link published Reels.
import type { Db } from '../db/database.ts';
import { randomUUID } from 'node:crypto';
import { generateIdea, rewritePart, type Idea, type RewritablePart } from '../core/ideas.ts';
import { DAY, HOUR, nextLocalSlot } from '../core/time.ts';
import { getUser, insertReel, notify } from './store.ts';
import { enqueue, cancelUserJobs } from './jobs.ts';
import { normalizePermalink } from '../core/csv.ts';

export type PlanRow = { id: string; alert_id: string | null; trend_id: string | null; title: string; format: string; idea_json: string; variant: number; status: string; scheduled_for: number | null; published_reel_id: string | null; created_at: number; updated_at: number };
export type PlanView = Omit<PlanRow, 'idea_json'> & { idea: Idea };

export function getPlan(db: Db, userId: string, planId: string): PlanView | null {
  const row = db.prepare('SELECT * FROM plans WHERE id = ? AND user_id = ?').get(planId, userId) as PlanRow | undefined;
  if (!row) return null;
  const { idea_json, ...rest } = row;
  return { ...rest, idea: JSON.parse(idea_json) as Idea };
}

export function listPlans(db: Db, userId: string): PlanView[] {
  return (db.prepare('SELECT * FROM plans WHERE user_id = ? ORDER BY COALESCE(scheduled_for, created_at)').all(userId) as PlanRow[])
    .map(({ idea_json, ...rest }) => ({ ...rest, idea: JSON.parse(idea_json) as Idea }));
}

/** One plan per alert: repeated taps return the existing plan instead of creating a duplicate. */
export function makePlanFromAlert(db: Db, userId: string, alertId: string, now: number): PlanView | null {
  const user = getUser(db, userId);
  const alert = db.prepare(`SELECT a.id, a.trend_id, t.title, t.niche FROM alerts a JOIN trends t ON t.id = a.trend_id AND t.user_id = a.user_id
    WHERE a.id = ? AND a.user_id = ?`).get(alertId, userId) as { id: string; trend_id: string; title: string; niche: string } | undefined;
  if (!user || !alert) return null;
  const existing = db.prepare('SELECT id FROM plans WHERE alert_id = ? AND user_id = ?').get(alertId, userId) as { id: string } | undefined;
  if (existing) return getPlan(db, userId, existing.id);
  const idea = generateIdea({ trendTitle: alert.title, niche: alert.niche, style: user.style, audience: user.audience, filmMinutes: user.film_minutes, seedText: alert.id });
  const id = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`INSERT INTO plans (id, user_id, alert_id, trend_id, title, format, idea_json, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`).run(id, userId, alertId, alert.trend_id, `Reel: ${alert.title}`, alert.title, JSON.stringify(idea), now, now);
    db.prepare(`UPDATE alerts SET state = 'saved' WHERE id = ? AND user_id = ?`).run(alertId, userId);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return getPlan(db, userId, id);
}

export function rewritePlanPart(db: Db, userId: string, planId: string, part: RewritablePart, now: number): PlanView | null {
  const plan = getPlan(db, userId, planId);
  if (!plan) return null;
  const variant = plan.variant + 1;
  const idea = rewritePart(plan.idea, part, variant);
  db.prepare('UPDATE plans SET idea_json = ?, variant = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(idea), variant, now, planId, userId);
  return getPlan(db, userId, planId);
}

export function saveCaption(db: Db, userId: string, planId: string, caption: string, now: number): boolean {
  const plan = getPlan(db, userId, planId);
  if (!plan) return false;
  const idea = { ...plan.idea, caption: caption.trim().slice(0, 2200) };
  db.prepare('UPDATE plans SET idea_json = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(idea), now, planId, userId);
  return true;
}

export const MAX_SCHEDULE_DAYS = 60;

export type ScheduleResult = { ok: true } | { ok: false; error: string };

/** Schedule (or reschedule) a manual-handoff reminder. Reminders are in-app only; nothing is posted to Instagram. */
export function schedulePlan(db: Db, userId: string, planId: string, whenUtc: number, now: number): ScheduleResult {
  const plan = getPlan(db, userId, planId);
  if (!plan) return { ok: false, error: 'Plan not found' };
  if (plan.status === 'published') return { ok: false, error: 'Published plans cannot be rescheduled' };
  if (whenUtc <= now + 5 * 60_000) return { ok: false, error: 'Pick a time at least 5 minutes from now' };
  if (whenUtc > now + MAX_SCHEDULE_DAYS * DAY) return { ok: false, error: `Pick a time within ${MAX_SCHEDULE_DAYS} days` };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`UPDATE plans SET status = 'scheduled', scheduled_for = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(whenUtc, now, planId, userId);
    db.prepare(`DELETE FROM jobs WHERE user_id = ? AND type = 'send_reminder' AND status = 'queued' AND dedupe_key LIKE ?`).run(userId, `reminder:${planId}:%`);
    enqueue(db, { type: 'send_reminder', dedupeKey: `reminder:${planId}:${whenUtc}`, userId, payload: { planId }, runAt: Math.max(now, whenUtc - HOUR / 4), now });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { ok: true };
}

export function cancelPlan(db: Db, userId: string, planId: string, now: number): boolean {
  const plan = getPlan(db, userId, planId);
  if (!plan || plan.status === 'published') return false;
  db.prepare(`UPDATE plans SET status = 'cancelled', scheduled_for = NULL, updated_at = ? WHERE id = ? AND user_id = ?`).run(now, planId, userId);
  db.prepare(`UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE user_id = ? AND type = 'send_reminder' AND status = 'queued' AND dedupe_key LIKE ?`).run(now, userId, `reminder:${planId}:%`);
  return true;
}

/** Link a Reel the creator published (by permalink) back to the original trend. Metrics come later via import. */
export function linkPublished(db: Db, userId: string, planId: string, permalink: string, now: number): { ok: true; reelId: string } | { ok: false; error: string } {
  const plan = getPlan(db, userId, planId);
  if (!plan) return { ok: false, error: 'Plan not found' };
  const link = normalizePermalink(permalink);
  if (!link) return { ok: false, error: 'Use an instagram.com/reel/ or /p/ link' };
  insertReel(db, userId, { permalink: link, format: plan.format, publishedAt: now, source: 'manual', views: null, reach: null, shares: null, saves: null, follows: null, watchSeconds: null, now, trendId: plan.trend_id });
  const reel = db.prepare('SELECT id FROM reels WHERE user_id = ? AND permalink = ?').get(userId, link) as { id: string };
  db.prepare(`UPDATE plans SET status = 'published', published_reel_id = ?, scheduled_for = NULL, updated_at = ? WHERE id = ? AND user_id = ?`).run(reel.id, now, planId, userId);
  return { ok: true, reelId: reel.id };
}

export function reminderBody(plan: PlanView): { title: string; body: string } {
  return { title: 'Time to post your Reel', body: `${plan.title}: open Instagram yourself and add the audio there. Reelwave never posts for you.` };
}

/** Called by the worker. Idempotent through the notifications dedupe key. */
export function deliverReminder(db: Db, userId: string, planId: string, now: number): boolean {
  const plan = getPlan(db, userId, planId);
  if (!plan || plan.status !== 'scheduled') return false;
  const { title, body } = reminderBody(plan);
  return notify(db, { userId, dedupeKey: `reminder:${planId}:${plan.scheduled_for}`, kind: 'reminder', title, body, link: `/planner#plan-${planId}`, now });
}

export function cancelAllForUser(db: Db, userId: string, now: number): number {
  return cancelUserJobs(db, userId, now);
}
