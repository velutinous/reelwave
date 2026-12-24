// Route table. Every handler that reads or writes user data requires ctx.user; all queries are user-scoped.
import { route, redirect, send, endSession, bindSessionUser, newSession, loadSession, log, type Ctx } from './http.ts';
import { layout, esc } from './html.ts';
import * as pages from './pages.ts';
import { CSS } from './styles.ts';
import { createDemoSandbox, deleteAccount, exportAccount } from '../app/account.ts';
import { detectForUser } from '../app/alerts.ts';
import { makePlanFromAlert, rewritePlanPart, saveCaption, schedulePlan, cancelPlan, linkPublished, listPlans, getPlan } from '../app/plans.ts';
import { previewImport, applyImport, addManualReel, exportReelsCsv } from '../app/reels.ts';
import { startConnect, completeConnect, disconnect, handleDeauthorize, handleDataDeletion } from '../app/instagram-flow.ts';
import { addWatchTerm, removeWatchTerm, setTrendMuted, updateSettings, listWatchTerms } from '../app/store.ts';
import { normalizePermalink, REEL_CSV_TEMPLATE } from '../core/csv.ts';
import { coverSvg } from '../core/ideas.ts';
import { HOUR, DAY, parseLocalDateTime, toIcsUtc, isValidTimeZone } from '../core/time.ts';

const CACHE_HEADER = 'public, max-age=3600';

function requireUser(ctx: Ctx): boolean {
  if (ctx.user) return true;
  redirect(ctx, '/?notice=session');
  return false;
}

function text(ctx: Ctx, key: string): string {
  return (ctx.form.get(key) ?? '').trim();
}

function metaOn(ctx: Ctx): boolean {
  return ctx.config.meta !== null;
}

function html(ctx: Ctx, status: number, body: string): void {
  send(ctx, status, body);
}

function notFoundPage(ctx: Ctx): void {
  html(ctx, 404, layout({ title: 'Not found', user: ctx.user, csrf: ctx.csrf, body: '<h1>Not found</h1><p>That item is not in your Reelwave account.</p>' }));
}

// ---- Landing and sandbox ----------------------------------------------------------------------
route('GET', '/', (ctx) => {
  loadSession(ctx, true);
  if (!ctx.sessionHash) newSession(ctx, null);
  if (ctx.user) return redirect(ctx, '/today');
  html(ctx, 200, pages.landing(ctx, metaOn(ctx)));
});

route('POST', '/demo', (ctx) => {
  loadSession(ctx, true);
  const id = createDemoSandbox(ctx.db, ctx.now, ctx.config.demoTtlHours);
  bindSessionUser(ctx, id);
  redirect(ctx, '/today?notice=demo_ready');
}, 'auth');

route('POST', '/demo/reset', (ctx) => {
  if (!requireUser(ctx)) return;
  if (ctx.user!.mode !== 'demo') return redirect(ctx, '/today');
  const old = ctx.user!.id;
  bindSessionUser(ctx, null);
  deleteAccount(ctx.db, old, ctx.now);
  const id = createDemoSandbox(ctx.db, ctx.now, ctx.config.demoTtlHours);
  bindSessionUser(ctx, id);
  redirect(ctx, '/today?notice=demo_reset');
});

route('POST', '/logout', (ctx) => {
  endSession(ctx);
  redirect(ctx, '/');
});

// ---- Today and alerts -------------------------------------------------------------------------
route('GET', '/today', (ctx) => {
  if (!requireUser(ctx)) return;
  html(ctx, 200, pages.today(ctx, { metaConfigured: metaOn(ctx) }));
});

route('POST', '/today/refresh', (ctx) => {
  if (!requireUser(ctx)) return;
  detectForUser(ctx.db, ctx.user!.id, ctx.now);
  redirect(ctx, '/today?notice=refreshed');
});

route('GET', '/alerts/:id', (ctx) => {
  if (!requireUser(ctx)) return;
  const body = pages.alertPage(ctx, ctx.params.id!);
  if (body === null) return notFoundPage(ctx);
  html(ctx, 200, body);
});

function alertAction(ctx: Ctx, action: 'saved' | 'dismissed'): void {
  const r = ctx.db.prepare(`UPDATE alerts SET state = ? WHERE id = ? AND user_id = ?`).run(action, ctx.params.id!, ctx.user!.id);
  if (Number(r.changes) !== 1) return notFoundPage(ctx);
  redirect(ctx, `/today?notice=${action}`);
}

route('POST', '/alerts/:id/save', (ctx) => { if (requireUser(ctx)) alertAction(ctx, 'saved'); });
route('POST', '/alerts/:id/dismiss', (ctx) => { if (requireUser(ctx)) alertAction(ctx, 'dismissed'); });

route('POST', '/alerts/:id/snooze', (ctx) => {
  if (!requireUser(ctx)) return;
  const r = ctx.db.prepare(`UPDATE alerts SET snoozed_until = ? WHERE id = ? AND user_id = ? AND state = 'new'`).run(ctx.now + 6 * HOUR, ctx.params.id!, ctx.user!.id);
  if (Number(r.changes) !== 1) return notFoundPage(ctx);
  redirect(ctx, '/today?notice=snoozed');
});

route('POST', '/alerts/:id/feedback', (ctx) => {
  if (!requireUser(ctx)) return;
  const value = text(ctx, 'value');
  if (value !== 'useful' && value !== 'not_relevant') return redirect(ctx, '/today?notice=bad_input');
  const owned = ctx.db.prepare('SELECT 1 FROM alerts WHERE id = ? AND user_id = ?').get(ctx.params.id!, ctx.user!.id);
  if (!owned) return notFoundPage(ctx);
  ctx.db.prepare(`INSERT INTO alert_feedback (user_id, alert_id, value, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, alert_id) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`).run(ctx.user!.id, ctx.params.id!, value, ctx.now);
  redirect(ctx, '/today');
});

route('POST', '/alerts/:id/plan', (ctx) => {
  if (!requireUser(ctx)) return;
  const plan = makePlanFromAlert(ctx.db, ctx.user!.id, ctx.params.id!, ctx.now);
  if (!plan) return notFoundPage(ctx);
  redirect(ctx, `/plans/${plan.id}?notice=planned`);
});

// ---- Trends and watchlist ---------------------------------------------------------------------
route('GET', '/trends', (ctx) => { if (requireUser(ctx)) html(ctx, 200, pages.trendsPage(ctx)); });

route('POST', '/trends/:id/mute', (ctx) => {
  if (!requireUser(ctx)) return;
  const row = ctx.db.prepare('SELECT muted FROM trends WHERE id = ? AND user_id = ?').get(ctx.params.id!, ctx.user!.id) as { muted: number } | undefined;
  if (!row) return notFoundPage(ctx);
  setTrendMuted(ctx.db, ctx.user!.id, ctx.params.id!, row.muted === 0);
  redirect(ctx, '/trends');
});

route('POST', '/watch', (ctx) => {
  if (!requireUser(ctx)) return;
  const term = text(ctx, 'term').toLowerCase();
  const kind = text(ctx, 'kind');
  if (term.length < 2 || term.length > 60 || (kind !== 'include' && kind !== 'exclude') || listWatchTerms(ctx.db, ctx.user!.id).length >= 30) {
    return redirect(ctx, '/trends?notice=bad_input');
  }
  addWatchTerm(ctx.db, ctx.user!.id, term, kind);
  redirect(ctx, '/trends?notice=saved');
});

route('POST', '/watch/:id/delete', (ctx) => {
  if (!requireUser(ctx)) return;
  removeWatchTerm(ctx.db, ctx.user!.id, ctx.params.id!);
  redirect(ctx, '/trends');
});

// ---- Reels and import -------------------------------------------------------------------------
route('GET', '/reels', (ctx) => { if (requireUser(ctx)) html(ctx, 200, pages.reelsPage(ctx)); });

route('POST', '/reels', (ctx) => {
  if (!requireUser(ctx)) return;
  const permalink = normalizePermalink(text(ctx, 'permalink'));
  const format = text(ctx, 'format');
  const publishedAt = Date.parse(text(ctx, 'published'));
  const num = (k: string): number | null | 'bad' => {
    const v = text(ctx, k);
    if (v === '') return null;
    return /^\d{1,12}$/.test(v) ? Number(v) : 'bad';
  };
  const views = num('views'), reach = num('reach'), follows = num('follows');
  if (!permalink || !format || format.length > 60 || Number.isNaN(publishedAt) || publishedAt > ctx.now || views === 'bad' || reach === 'bad' || follows === 'bad'
      || (typeof views === 'number' && typeof reach === 'number' && reach > views)) {
    return redirect(ctx, '/reels?notice=bad_input');
  }
  addManualReel(ctx.db, ctx.user!.id, { permalink, format, publishedAt, views, reach, follows, saves: null, shares: null, watchSeconds: null, now: ctx.now });
  redirect(ctx, '/reels?notice=reel_added');
});

route('GET', '/reels/import', (ctx) => { if (requireUser(ctx)) html(ctx, 200, pages.importPage(ctx, null)); });

route('POST', '/reels/import', (ctx) => {
  if (!requireUser(ctx)) return;
  const { importId, preview } = previewImport(ctx.db, ctx.user!.id, text(ctx, 'csv'), ctx.now);
  html(ctx, 200, pages.importPage(ctx, { id: importId, data: preview }));
});

route('POST', '/reels/import/:id/apply', (ctx) => {
  if (!requireUser(ctx)) return;
  const result = applyImport(ctx.db, ctx.user!.id, ctx.params.id!, ctx.now);
  if (!result) return notFoundPage(ctx);
  redirect(ctx, '/reels?notice=imported');
});

route('GET', '/reels/template.csv', (ctx) => {
  ctx.res.setHeader('Content-Disposition', 'attachment; filename="reelwave-reels-template.csv"');
  send(ctx, 200, REEL_CSV_TEMPLATE, 'text/csv; charset=utf-8');
});

route('GET', '/reels/export.csv', (ctx) => {
  if (!requireUser(ctx)) return;
  ctx.res.setHeader('Content-Disposition', 'attachment; filename="reelwave-reels.csv"');
  send(ctx, 200, exportReelsCsv(ctx.db, ctx.user!.id), 'text/csv; charset=utf-8');
});

// ---- Plans and planner ------------------------------------------------------------------------
route('GET', '/plans/:id', (ctx) => {
  if (!requireUser(ctx)) return;
  const body = pages.planPage(ctx, ctx.params.id!);
  if (body === null) return notFoundPage(ctx);
  html(ctx, 200, body);
});

route('GET', '/plans/:id/cover.svg', (ctx) => {
  if (!requireUser(ctx)) return;
  if (!getPlan(ctx.db, ctx.user!.id, ctx.params.id!)) return notFoundPage(ctx);
  ctx.res.setHeader('Cache-Control', CACHE_HEADER);
  send(ctx, 200, coverSvg(ctx.params.id!), 'image/svg+xml');
});

route('POST', '/plans/:id/rewrite', (ctx) => {
  if (!requireUser(ctx)) return;
  const part = text(ctx, 'part');
  if (part !== 'hook' && part !== 'caption' && part !== 'cta') return redirect(ctx, '/today?notice=bad_input');
  const plan = rewritePlanPart(ctx.db, ctx.user!.id, ctx.params.id!, part, ctx.now);
  if (!plan) return notFoundPage(ctx);
  redirect(ctx, `/plans/${plan.id}?notice=rewritten`);
});

route('POST', '/plans/:id/caption', (ctx) => {
  if (!requireUser(ctx)) return;
  if (!saveCaption(ctx.db, ctx.user!.id, ctx.params.id!, text(ctx, 'caption'), ctx.now)) return notFoundPage(ctx);
  redirect(ctx, `/plans/${ctx.params.id}?notice=caption_saved`);
});

route('POST', '/plans/:id/schedule', (ctx) => {
  if (!requireUser(ctx)) return;
  const user = ctx.user!;
  const when = parseLocalDateTime(text(ctx, 'when'), user.time_zone);
  if (when === null) return redirect(ctx, `/plans/${ctx.params.id}?notice=bad_input`);
  if (when <= ctx.now + 5 * 60_000) return redirect(ctx, `/plans/${ctx.params.id}?notice=time_past`);
  if (when > ctx.now + 60 * DAY) return redirect(ctx, `/plans/${ctx.params.id}?notice=time_far`);
  const res = schedulePlan(ctx.db, user.id, ctx.params.id!, when, ctx.now);
  if (!res.ok) return notFoundPage(ctx);
  redirect(ctx, `/planner?notice=scheduled`);
});

route('POST', '/plans/:id/cancel', (ctx) => {
  if (!requireUser(ctx)) return;
  if (!cancelPlan(ctx.db, ctx.user!.id, ctx.params.id!, ctx.now)) return notFoundPage(ctx);
  redirect(ctx, '/planner?notice=cancelled');
});

route('POST', '/plans/:id/published', (ctx) => {
  if (!requireUser(ctx)) return;
  const res = linkPublished(ctx.db, ctx.user!.id, ctx.params.id!, text(ctx, 'link'), ctx.now);
  if (!res.ok) return redirect(ctx, `/plans/${ctx.params.id}?notice=bad_input`);
  redirect(ctx, `/plans/${ctx.params.id}?notice=linked`);
});

route('GET', '/planner', (ctx) => { if (requireUser(ctx)) html(ctx, 200, pages.plannerPage(ctx)); });

route('GET', '/planner.ics', (ctx) => {
  if (!requireUser(ctx)) return;
  const esc2 = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const events = listPlans(ctx.db, ctx.user!.id).filter((p) => p.status === 'scheduled' && p.scheduled_for !== null).map((p) => [
    'BEGIN:VEVENT',
    `UID:${p.id}@reelwave.invalid`,
    `DTSTAMP:${toIcsUtc(ctx.now)}`,
    `DTSTART:${toIcsUtc(p.scheduled_for as number)}`,
    `DTEND:${toIcsUtc((p.scheduled_for as number) + 20 * 60_000)}`,
    `SUMMARY:${esc2('Post Reel (manual): ' + p.format)}`,
    `DESCRIPTION:${esc2('Reminder only. Open Instagram yourself and add the audio there. Reelwave never posts for you.')}`,
    'END:VEVENT',
  ].join('\r\n'));
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Reelwave//EN', 'CALSCALE:GREGORIAN', ...events, 'END:VCALENDAR'].join('\r\n') + '\r\n';
  ctx.res.setHeader('Content-Disposition', 'attachment; filename="reelwave-planner.ics"');
  send(ctx, 200, body, 'text/calendar; charset=utf-8');
});

// ---- Settings, account, export ----------------------------------------------------------------
route('GET', '/settings', (ctx) => { if (requireUser(ctx)) html(ctx, 200, pages.settingsPage(ctx, metaOn(ctx))); });

route('POST', '/settings', (ctx) => {
  if (!requireUser(ctx)) return;
  const niche = text(ctx, 'niche');
  const region = text(ctx, 'region').toUpperCase();
  const tz = text(ctx, 'time_zone');
  const mult = Number(text(ctx, 'alert_min_multiple'));
  const cap = Number(text(ctx, 'daily_alert_cap'));
  const film = Number(text(ctx, 'film_minutes'));
  const style = text(ctx, 'style');
  const audience = text(ctx, 'audience').slice(0, 80);
  const ok = ['outdoor', 'stationery', 'fitness'].includes(niche) && /^[A-Z]{2}$/.test(region) && isValidTimeZone(tz)
    && Number.isFinite(mult) && mult >= 1.25 && mult <= 10 && Number.isInteger(cap) && cap >= 0 && cap <= 20
    && Number.isInteger(film) && film >= 5 && film <= 240 && ['playful', 'deadpan', 'calm'].includes(style);
  if (!ok) return redirect(ctx, '/settings?notice=bad_input');
  updateSettings(ctx.db, ctx.user!.id, { niche, region, timeZone: tz, language: 'en', alertMinMultiple: mult, dailyAlertCap: cap, quietStart: 22, quietEnd: 7, filmMinutes: film, style, audience });
  redirect(ctx, '/settings?notice=settings_saved');
});

route('POST', '/account/disconnect', (ctx) => {
  if (!requireUser(ctx)) return;
  disconnect(ctx.db, ctx.user!.id, ctx.now);
  redirect(ctx, '/settings?notice=disconnected');
});

route('POST', '/account/delete', (ctx) => {
  if (!requireUser(ctx)) return;
  deleteAccount(ctx.db, ctx.user!.id, ctx.now);
  endSession(ctx);
  redirect(ctx, '/?notice=deleted');
});

route('GET', '/account/export.json', (ctx) => {
  if (!requireUser(ctx)) return;
  const data = exportAccount(ctx.db, ctx.user!.id, ctx.now);
  ctx.res.setHeader('Content-Disposition', 'attachment; filename="reelwave-export.json"');
  send(ctx, 200, JSON.stringify(data, null, 2), 'application/json; charset=utf-8');
});

route('GET', '/account/deletion', (ctx) => {
  html(ctx, 200, layout({ title: 'Data deletion', user: null, body: '<h1>Data deletion</h1><p>If you asked Meta to delete your Instagram data, the Reelwave account linked to it was deleted. Nothing else is kept.</p>' }));
});

// ---- Instagram connect ------------------------------------------------------------------------
function unconfigured(ctx: Ctx): void {
  html(ctx, 503, layout({ title: 'Instagram not configured', user: ctx.user, csrf: ctx.csrf, body: `
<h1>Instagram connection is not configured</h1>
<p>This instance has no Meta developer credentials, so no real Instagram login can start. Nothing is simulated. Try the sample sandbox instead.</p>
<form method="post" action="/demo">${'<input type="hidden" name="_csrf" value="' + esc(ctx.csrf) + '">'}<button class="primary" type="submit">Try demo without signup</button></form>` }));
}

route('GET', '/auth/instagram/start', (ctx) => {
  const meta = ctx.config.meta;
  if (!meta) return unconfigured(ctx);
  loadSession(ctx, true);
  if (!ctx.sessionHash) newSession(ctx, null);
  if (ctx.user?.mode === 'demo') return redirect(ctx, '/settings?notice=demo_session');
  const url = startConnect(ctx.db, { sessionHash: ctx.sessionHash!, meta, now: ctx.now });
  ctx.res.statusCode = 302;
  ctx.res.setHeader('Location', url);
  if (ctx.setCookies.length) ctx.res.setHeader('Set-Cookie', ctx.setCookies);
  ctx.res.end();
}, 'auth');

route('GET', '/auth/instagram/callback', async (ctx) => {
  const meta = ctx.config.meta;
  if (!meta || !ctx.config.tokenKey) return unconfigured(ctx);
  loadSession(ctx, true);
  if (!ctx.sessionHash) newSession(ctx, null);
  const p = ctx.url.searchParams;
  const out = await completeConnect(ctx.db, {
    sessionHash: ctx.sessionHash!, sessionUserId: ctx.user?.id ?? null,
    state: p.get('state'), code: p.get('code'), error: p.get('error'),
    meta, tokenKey: ctx.config.tokenKey, now: ctx.now,
  });
  switch (out.kind) {
    case 'connected':
      bindSessionUser(ctx, out.userId);
      return redirect(ctx, '/settings?notice=connected');
    case 'denied': return redirect(ctx, '/?notice=denied');
    case 'invalid_state': return redirect(ctx, '/?notice=invalid_state');
    case 'personal_account': return redirect(ctx, '/?notice=personal_account');
    case 'already_connected': return redirect(ctx, '/?notice=already_connected');
    case 'demo_session': return redirect(ctx, '/settings?notice=demo_session');
    case 'error':
      log('warn', 'instagram connect failed', { reason: out.message });
      return redirect(ctx, '/?notice=bad_input');
  }
}, 'auth');

// Meta server-to-server callbacks: signed_request verified with the app secret before any change.
route('POST', '/webhooks/meta/deauthorize', (ctx) => {
  const meta = ctx.config.meta;
  if (!meta) return send(ctx, 503, 'not configured', 'text/plain');
  const ok = handleDeauthorize(ctx.db, text(ctx, 'signed_request'), meta.appSecret, ctx.now);
  send(ctx, ok ? 200 : 400, ok ? 'ok' : 'invalid request', 'text/plain');
}, 'webhook');

route('POST', '/webhooks/meta/data-deletion', (ctx) => {
  const meta = ctx.config.meta;
  if (!meta) return send(ctx, 503, 'not configured', 'text/plain');
  const out = handleDataDeletion(ctx.db, text(ctx, 'signed_request'), meta.appSecret);
  if (!out) return send(ctx, 400, 'invalid request', 'text/plain');
  send(ctx, 200, JSON.stringify({ url: new URL('/account/deletion', ctx.config.baseUrl).toString(), confirmation_code: out.confirmationCode }), 'application/json');
}, 'webhook');

// ---- Health and static ------------------------------------------------------------------------
route('GET', '/healthz', (ctx) => {
  let db = 'ok';
  try { ctx.db.prepare('SELECT 1').get(); } catch { db = 'error'; }
  send(ctx, db === 'ok' ? 200 : 503, JSON.stringify({ ok: db === 'ok', db, instagram: metaOn(ctx) ? 'configured' : 'not_configured' }), 'application/json');
});

route('GET', '/static/app.css', (ctx) => {
  ctx.res.setHeader('Cache-Control', CACHE_HEADER);
  send(ctx, 200, CSS, 'text/css; charset=utf-8');
}, 'static');

