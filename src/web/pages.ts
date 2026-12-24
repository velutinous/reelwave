// Page renderers. Each takes the request context; callers have already scoped every read to ctx.user.
import type { Ctx } from './http.ts';
import { esc, layout, csrfField } from './html.ts';
import { sparkline, barChart } from './charts.ts';
import { HOUR, DAY, formatHumanTime, formatLocalDateTime } from '../core/time.ts';
import { observationsFor, reelsFor, followerSeries, listWatchTerms, notificationsFor, type UserRow } from '../app/store.ts';
import { feedStatus, risingSearches } from '../app/feeds.ts';
import { followerGrowth, insights, nextExperiment, per1k, median } from '../core/metrics.ts';
import { round1 } from '../core/trends.ts';
import { confidenceText } from '../core/confidence.ts';
import { getPlan, listPlans } from '../app/plans.ts';
import { coverSvg } from '../core/ideas.ts';
import { REEL_CSV_TEMPLATE } from '../core/csv.ts';
import type { ImportPreview } from '../core/csv.ts';
import { MAX_SCHEDULE_DAYS } from '../app/plans.ts';

type AlertRow = {
  id: string; trend_id: string; stage: string; pace_previous: number; pace_latest: number; multiple: number; window_hours: number;
  latest_observed_at: number; recheck_at: number; score: number; confidence: string; factors_json: string; state: string; created_at: number;
};

const STAGE_LABEL: Record<string, string> = { emerging: 'Emerging', rising: 'Rising', peaking: 'Peaking', cooling: 'Cooling' };
const TZ = (u: UserRow) => u.time_zone;

export function landing(ctx: Ctx, metaConfigured: boolean): string {
  const connect = metaConfigured
    ? `<a class="btn" href="/auth/instagram/start">Connect Instagram</a>`
    : `<div class="card state"><strong>Instagram connection is not set up on this instance.</strong><p class="small muted">The operator needs to add Meta developer credentials. Nothing is simulated here. You can still try the sample sandbox.</p></div>`;
  return layout({
    title: 'Home', user: null, notice: ctx.url.searchParams.get('notice'), body: `
<section class="landing">
<h1>One timely trend for your niche, turned into an original Reel</h1>
<p class="muted">Reelwave watches timestamped trend evidence, flags acceleration early, drafts an original Reel plan in one tap, and shows whether your follows moved.</p>
<div class="hero-cta">
<form method="post" action="/demo" class="stack">${csrfField(ctx.csrf)}
<button class="primary" type="submit">Try demo without signup</button>
<p class="small muted">A private sample sandbox with synthetic data. No Instagram login, no network writes, reset anytime.</p>
</form>
<div class="stack">${connect}
<p class="small muted">Connect Instagram uses Meta's official Instagram login for Creator and Business accounts. Personal accounts are not supported by the API; use the demo or a CSV import.</p>
</div>
</div>
<h2>What you will see</h2>
<ul class="clean">
<li><strong>On your page:</strong> your own measured Reels and labelled formats.</li>
<li><strong>Rising searches:</strong> attributed Google Trends items, UK by default. Search interest alone is never called an Instagram trend.</li>
<li><strong>Reels trends:</strong> dated counts you or your import record. Alerts only come from this evidence.</li>
</ul>
</section>` });
}

export function today(ctx: Ctx, opts: { metaConfigured: boolean }): string {
  const user = ctx.user!;
  const now = ctx.now;
  const top = ctx.db.prepare(`SELECT * FROM alerts WHERE user_id = ? AND state = 'new' AND (snoozed_until IS NULL OR snoozed_until < ?) ORDER BY score DESC, created_at DESC LIMIT 1`)
    .get(user.id, now) as AlertRow | undefined;
  const hero = top ? alertCard(ctx, top, true) : `<div class="card empty"><h2>Nothing strong today</h2><p>No trend passes the bar right now. Alerts need three readings at comparable intervals, enough new uses, a fresh reading and a clear multiple over the earlier pace.</p><form method="post" action="/today/refresh" class="inline">${csrfField(ctx.csrf)}<button type="submit">Check again</button></form> <a href="/reels/import">Add counts from your Reels</a></div>`;
  const growth = growthSection(ctx);
  const recent = reelsFor(ctx.db, user.id).slice(0, 3);
  const recentHtml = recent.length ? `<ul class="clean">${recent.map((r) => `<li><span class="chip">${esc(r.format)}</span> <span class="small muted">${esc(formatHumanTime(r.published_at, TZ(user)).split(' (')[0])}</span><br><span class="num">${r.views ?? 'n/a'} views</span> · <span class="num">${per1k(r.follows, r.reach) ?? 'n/a'}</span> follows per 1,000 reached</li>`).join('')}</ul><p class="small"><a href="/reels">All Reels</a></p>` : `<p class="muted">No Reels yet. <a href="/reels">Add one</a> or import a CSV.</p>`;
  return layout({
    title: 'Today', user, active: 'today', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<h1>Today</h1>
${hero}
<h2>Growth</h2>
${growth}
<h2>Recent Reels</h2>
${recentHtml}
${opts.metaConfigured || user.mode === 'demo' ? '' : '<p class="small muted">Connect Instagram in Settings to use your own data.</p>'}
`,
  });
}

function growthSection(ctx: Ctx): string {
  const user = ctx.user!;
  const series = followerSeries(ctx.db, user.id);
  const windows = [7, 30, 90].map((d) => ({ d, g: followerGrowth(series, ctx.now, d) }));
  const reels = reelsFor(ctx.db, user.id);
  const conv = reels.map((r) => per1k(r.follows, r.reach)).filter((x): x is number => x !== null);
  const convMedian = median(conv);
  const items = windows.map((w) => ({ label: `${w.d} days`, value: w.g.change }));
  const rows = windows.map((w) => `<tr><th scope="row">${w.d} days</th><td class="num">${w.g.change === null ? 'Not enough history' : (w.g.change > 0 ? '+' : '') + w.g.change}</td><td class="num">${w.g.previous === null ? 'n/a' : (w.g.previous > 0 ? '+' : '') + w.g.previous}</td></tr>`).join('');
  const total = series.length ? series[series.length - 1]!.followers : null;
  return `<div class="card">
<div class="stats">
<div class="stat"><span class="small muted">Followers (lifetime total)</span><b>${total ?? 'n/a'}</b></div>
<div class="stat"><span class="small muted">Follows per 1,000 reached (median)</span><b>${convMedian ?? 'n/a'}</b></div>
</div>
${barChart(items, 'Follower change over 7, 30 and 90 days')}
<table><caption class="small muted">Change in period vs the preceding comparable period. Totals are not deltas.</caption><thead><tr><th scope="col">Period</th><th scope="col">Change</th><th scope="col">Previous period</th></tr></thead><tbody>${rows}</tbody></table>
<p class="small muted">Follows per 1,000 reached = Reel follows ÷ Reel reach × 1,000. Account-wide follower changes are not attributed to one Reel.</p>
</div>`;
}

export function alertCard(ctx: Ctx, a: AlertRow, hero: boolean): string {
  const user = ctx.user!;
  const trend = ctx.db.prepare('SELECT title, evidence, niche, source_label FROM trends WHERE id = ? AND user_id = ?').get(a.trend_id, user.id) as { title: string; niche: string; source_label: string } | undefined;
  if (!trend) return '';
  const factors = JSON.parse(a.factors_json) as Array<{ name: string; text: string }>;
  const obs = observationsFor(ctx.db, user.id, a.trend_id).map((o) => ({ at: o.observed_at, uses: o.uses }));
  const formatReels = reelsFor(ctx.db, user.id).filter((r) => r.format === trend.title);
  const onPage = formatReels.length
    ? `${formatReels.length} of your Reels use this format. Median follows per 1,000 reached: ${median(formatReels.map((r) => per1k(r.follows, r.reach)).filter((x): x is number => x !== null)) ?? 'n/a'} (source: your measured Reels, ${user.mode === 'demo' ? 'SAMPLE' : 'your account'}).`
    : 'No Reels of yours use this format yet, so there is no measured comparison.';
  const searches = risingSearches(ctx.db, user.id, user.mode, user.region, [trend.title.split(' ')[0] ?? '', ...listWatchTerms(ctx.db, user.id).filter((t) => t.kind === 'include').map((t) => t.term)]);
  const feed = feedStatus(ctx.db, user.region, ctx.now);
  const searchHtml = searches.length
    ? `<ul class="clean">${searches.map((s) => `<li>${s.url ? `<a href="${esc(s.url)}" rel="noopener noreferrer nofollow">${esc(s.title)}</a>` : esc(s.title)} <span class="small muted">${s.approx !== null ? `about ${s.approx}+ searches (approximate bucket)` : ''}</span></li>`).join('')}</ul><p class="small muted">${user.mode === 'demo' ? 'SAMPLE: synthetic rising searches.' : `Source: Google Trends Trending Now, ${esc(user.region)}, attributed and linked.`} Context only, not an Instagram trend.</p>`
    : `<p class="muted">No matching rising search in ${esc(user.region)} right now. ${feed?.stale ? 'The feed is stale, so this is not current.' : ''}</p>`;
  const reelsHtml = `<p>${esc(trend.source_label)}: ${obs.map((o) => o.uses).join(' → ')} uses across ${obs.length} readings at ${round1(a.window_hours)}h intervals.</p>
<p><strong>${round1(a.pace_previous)} → ${round1(a.pace_latest)} new uses/hour</strong>, <strong>${a.multiple}× pace</strong>. Latest reading ${esc(formatHumanTime(a.latest_observed_at, TZ(user)))}.</p>
${sparkline(obs, `${trend.title} cumulative uses`)}`;
  const factorList = factors.map((f) => `<li><strong>${esc(f.name)}:</strong> ${esc(f.text)}</li>`).join('');
  const sample = user.mode === 'demo' ? ' <span class="chip lime">SAMPLE fixture</span>' : '';
  return `<article class="card ${hero ? 'hero' : ''}" aria-labelledby="alert-${a.id}">
<div class="row"><span class="chip lime">${esc(STAGE_LABEL[a.stage] ?? a.stage)}</span><span class="chip">Confidence: ${esc(a.confidence)}</span><span class="chip">Niche: ${esc(trend.niche)}</span>${sample}</div>
<h2 id="alert-${a.id}">${esc(trend.title)}</h2>
<p class="muted small">Reelwave alert for a ${esc(trend.niche)} creator. Pace is measured from the readings below, not guessed.</p>
<div class="ev on_page"><h3><span class="tag">On your page</span></h3><p>${esc(onPage)}</p></div>
<div class="ev rising_searches"><h3><span class="tag">Rising searches</span></h3>${searchHtml}</div>
<div class="ev reels_trends"><h3><span class="tag">Reels trends</span></h3>${reelsHtml}</div>
<details><summary>Why this fits and how sure we are</summary>
<ul class="clean small">${factorList}</ul>
<p class="small">${esc(confidenceText(a.confidence))}</p>
<p class="small">Recheck after ${esc(formatHumanTime(a.recheck_at, TZ(user)))}.</p>
</details>
<div class="row">
<form method="post" action="/alerts/${a.id}/plan" class="inline">${csrfField(ctx.csrf)}<button class="primary" type="submit">Make my Reel</button></form>
<form method="post" action="/alerts/${a.id}/save" class="inline">${csrfField(ctx.csrf)}<button type="submit">Save</button></form>
<form method="post" action="/alerts/${a.id}/dismiss" class="inline">${csrfField(ctx.csrf)}<button class="danger" type="submit">Dismiss</button></form>
<form method="post" action="/alerts/${a.id}/snooze" class="inline">${csrfField(ctx.csrf)}<button type="submit">Snooze 6h</button></form>
</div>
<form method="post" action="/alerts/${a.id}/feedback" class="row small" aria-label="Was this alert useful?">${csrfField(ctx.csrf)}<span class="muted">Was this useful?</span><button name="value" value="useful" type="submit">Useful</button><button name="value" value="not_relevant" type="submit">Not relevant</button></form>
</article>`;
}

export function alertPage(ctx: Ctx, alertId: string): string | null {
  const a = ctx.db.prepare('SELECT * FROM alerts WHERE id = ? AND user_id = ?').get(alertId, ctx.user!.id) as AlertRow | undefined;
  if (!a) return null;
  return layout({ title: 'Alert', user: ctx.user, active: 'today', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `<p><a href="/today">← Today</a></p>${alertCard(ctx, a, false)}` });
}

export function trendsPage(ctx: Ctx): string {
  const user = ctx.user!;
  const trends = ctx.db.prepare('SELECT id, title, kind, evidence, niche, source_label, muted FROM trends WHERE user_id = ? ORDER BY evidence, title').all(user.id) as Array<{ id: string; title: string; kind: string; evidence: string; niche: string; source_label: string; muted: number }>;
  const terms = listWatchTerms(ctx.db, user.id);
  const feed = feedStatus(ctx.db, user.region, ctx.now);
  const searches = risingSearches(ctx.db, user.id, user.mode, user.region, terms.filter((t) => t.kind === 'include').map((t) => t.term));
  const section = (ev: string, label: string, body: string) => `<section class="ev ${ev}" aria-labelledby="h-${ev}"><h2 id="h-${ev}">${label}</h2>${body}</section>`;
  const onPage = trends.filter((t) => t.evidence === 'on_page');
  const reelsT = trends.filter((t) => t.evidence === 'reels_trends');
  const list = (xs: typeof trends) => xs.length ? `<ul class="clean">${xs.map((t) => {
    const pts = observationsFor(ctx.db, user.id, t.id).length;
    return `<li><strong>${esc(t.title)}</strong> <span class="chip">${esc(t.kind)}</span> ${t.muted ? '<span class="chip">muted</span>' : ''}<br><span class="small muted">${esc(t.source_label)} · ${pts} readings</span>
<form method="post" action="/trends/${t.id}/mute" class="inline">${csrfField(ctx.csrf)}<button type="submit">${t.muted ? 'Unmute' : 'Mute'} ${esc(t.title)}</button></form></li>`;
  }).join('')}</ul>` : '<p class="muted">Nothing here yet.</p>';
  const searchBody = searches.length ? `<ul class="clean">${searches.map((s) => `<li>${s.url ? `<a href="${esc(s.url)}" rel="noopener noreferrer nofollow">${esc(s.title)}</a>` : esc(s.title)} <span class="small muted">${s.approx !== null ? `~${s.approx}+ searches (bucket)` : ''}</span></li>`).join('')}</ul>` : '<p class="muted">No matching rising searches.</p>';
  const feedLine = user.mode === 'demo'
    ? '<p class="small">SAMPLE feed: synthetic, not live.</p>'
    : feed === null ? '<p class="small state">The public feed has not run yet for this region.</p>'
    : feed.lastError && !feed.lastOkAt ? '<p class="small state">Feed unavailable. Last error: ' + esc(feed.lastError) + '</p>'
    : `<p class="small">Last worked: ${feed.lastOkAt ? esc(formatHumanTime(feed.lastOkAt, TZ(user))) : 'never'} ${feed.stale ? '<span class="chip">stale: alerts suppressed</span>' : ''}</p>`;
  return layout({ title: 'Trends', user, active: 'trends', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<h1>Trends</h1>
<p class="muted small">Three kinds of evidence, kept separate. Only Reels trends can raise an alert.</p>
${section('on_page', 'On your page', list(onPage))}
${section('rising_searches', 'Rising searches', `${feedLine}${searchBody}<p class="small muted">Source: Google Trends Trending Now (${esc(user.region)}), linked. Approximate search volume buckets. Not an Instagram trend.</p>`)}
${section('reels_trends', 'Reels trends', list(reelsT) + '<p class="small muted">Add readings from a Reel or audio you can see in Instagram: paste a link, label it, and record dated counts.</p>')}
<h2>Watchlist</h2>
<div class="card">
<form method="post" action="/watch" class="stack">${csrfField(ctx.csrf)}
<label for="term">Keyword</label><input id="term" name="term" type="text" maxlength="60" required autocomplete="off">
<label for="kind">Type</label><select id="kind" name="kind"><option value="include">Include</option><option value="exclude">Exclude</option></select>
<button class="primary" type="submit">Add to watchlist</button></form>
<ul class="clean" aria-label="Watchlist">${terms.map((t) => `<li>${esc(t.kind === 'include' ? 'Include' : 'Exclude')}: <strong>${esc(t.term)}</strong>
<form method="post" action="/watch/${t.id}/delete" class="inline">${csrfField(ctx.csrf)}<button type="submit">Remove ${esc(t.term)}</button></form></li>`).join('') || '<li class="muted">No watch terms yet.</li>'}</ul>
</div>
<p class="small"><a href="/reels/import">Add a Reel link or counts</a> to create Reels trend readings.</p>
` });
}

export function reelsPage(ctx: Ctx): string {
  const user = ctx.user!;
  const reels = reelsFor(ctx.db, user.id);
  const ins = insights(reels.map((r) => ({ id: r.id, format: r.format, views: r.views, reach: r.reach, shares: r.shares, saves: r.saves, follows: r.follows })));
  const rows = reels.map((r) => `<tr><td><a href="${esc(r.permalink)}" rel="noopener noreferrer nofollow">Reel</a><br><span class="small muted">${esc(r.format)}</span></td><td class="num">${esc(new Date(r.published_at).toISOString().slice(0, 10))}</td><td class="num">${r.views ?? 'n/a'}</td><td class="num">${r.reach ?? 'n/a'}</td><td class="num">${r.follows ?? 'n/a'}</td><td class="num">${per1k(r.follows, r.reach) ?? 'n/a'}</td></tr>`).join('');
  return layout({ title: 'Reels', user, active: 'reels', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<h1>Reels</h1>
<p class="muted small">Follows per 1,000 reached is the primary conversion measure. Missing values show as n/a, never zero.</p>
${reels.length ? `<div class="card table-wrap"><table><caption class="sr-only">Your Reels with follow conversion</caption><thead><tr><th scope="col">Reel</th><th scope="col">Published</th><th scope="col">Views</th><th scope="col">Reach</th><th scope="col">Follows</th><th scope="col">Per 1,000 reached</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="card empty">No Reels yet.</div>'}
<h2>Insights</h2>
<div class="card"><ul class="clean">${ins.map((i) => `<li>${esc(i.text)}</li>`).join('') || '<li class="muted">No insights yet.</li>'}</ul>
<p><strong>Next experiment:</strong> ${esc(nextExperiment(reels.map((r) => ({ id: r.id, format: r.format, views: r.views, reach: r.reach, shares: r.shares, saves: r.saves, follows: r.follows }))))}</p></div>
<h2>Add a Reel you published</h2>
<div class="card"><form method="post" action="/reels" class="stack">${csrfField(ctx.csrf)}
<label for="permalink">Instagram link</label><input id="permalink" name="permalink" type="url" required placeholder="https://www.instagram.com/reel/…">
<label for="format">Format label</label><input id="format" name="format" type="text" maxlength="60" required>
<label for="published">Published (date)</label><input id="published" name="published" type="text" placeholder="2026-05-01" pattern="\\d{4}-\\d{2}-\\d{2}" required>
<label for="views">Views (optional)</label><input id="views" name="views" type="number" min="0" inputmode="numeric">
<label for="reach">Reach (optional)</label><input id="reach" name="reach" type="number" min="0" inputmode="numeric">
<label for="follows">Follows from this Reel (optional, only if Instagram returned it)</label><input id="follows" name="follows" type="number" min="0" inputmode="numeric">
<button class="primary" type="submit">Save Reel</button></form></div>
<p class="row"><a class="btn" href="/reels/import">Import CSV</a><a class="btn" href="/reels/template.csv">Download template</a><a class="btn" href="/reels/export.csv">Export CSV</a></p>
` });
}

export function importPage(ctx: Ctx, preview: { id: string; data: ImportPreview } | null): string {
  const p = preview;
  const previewHtml = p ? `<div class="card" aria-live="polite"><h2>Preview</h2>
<p>${p.data.rows.length} valid rows, ${p.data.errors.length} row errors, ${p.data.duplicates} duplicates within the file (kept once).</p>
${p.data.errors.length ? `<ul class="clean">${p.data.errors.slice(0, 50).map((e) => `<li class="error">Line ${e.line}: ${esc(e.message)}</li>`).join('')}</ul>` : ''}
${p.data.rows.length ? `<form method="post" action="/reels/import/${p.id}/apply" class="inline">${csrfField(ctx.csrf)}<button class="primary" type="submit">Apply ${p.data.rows.length} rows</button></form>` : '<p class="muted">Nothing valid to import. Fix the errors and preview again.</p>'}
</div>` : '';
  return layout({ title: 'Import', user: ctx.user, active: 'reels', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<h1>Import Reel counts</h1>
<p class="muted small">Paste CSV text from a spreadsheet. Blank cells stay unknown. Preview first; nothing is saved until you apply.</p>
<p><a href="/reels/template.csv">Download the template</a></p>
<div class="card"><form method="post" action="/reels/import" class="stack">${csrfField(ctx.csrf)}
<label for="csv">CSV text (max 1 MB, 500 rows)</label>
<textarea id="csv" name="csv" required spellcheck="false" placeholder="${esc(REEL_CSV_TEMPLATE.split('\n')[0])}"></textarea>
<button type="submit">Preview</button></form></div>
${previewHtml}` });
}

export function planPage(ctx: Ctx, planId: string): string | null {
  const user = ctx.user!;
  const p = getPlan(ctx.db, user.id, planId);
  if (!p) return null;
  const idea = p.idea;
  const hooks = idea.hooks.map((h) => `<li>${esc(h)}</li>`).join('');
  const shots = idea.shots.map((s) => `<li><span class="t">${s.start}–${s.end}s</span><div><strong>${esc(s.label)}.</strong> ${esc(s.visual)}<br><span class="small muted">Voice: ${esc(s.voice)}</span></div></li>`).join('');
  const slotHours = idea.slot.hours.map((h) => `${String(h).padStart(2, '0')}:00`).join(' or ');
  const slotNext = p.scheduled_for ? formatHumanTime(p.scheduled_for, TZ(user)) : 'Not scheduled';
  const published = p.status === 'published';
  return layout({ title: 'Plan', user, active: 'planner', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<p><a href="/planner">← Planner</a></p>
<div class="plan-head"><div class="cover">${coverSvg(p.id)}</div><div><h1>${esc(p.title)}</h1>
<span class="chip lime">${esc(p.status)}</span> <span class="chip">${idea.lengthSeconds}s</span>
<p class="small muted">Original plan built from the ${esc(p.format)} trend. You film it, you post it in Instagram.</p></div></div>
<h2>First-second hooks</h2>
<ol class="clean" aria-label="Hook options">${hooks}</ol>
<form method="post" action="/plans/${p.id}/rewrite" class="inline">${csrfField(ctx.csrf)}<input type="hidden" name="part" value="hook"><button type="submit">Rewrite hooks</button></form>
<h2>Shot list</h2>
<ol class="clean shots">${shots}</ol>
<h2>On-screen copy</h2>
<ul>${idea.overlay.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>
<h2>Caption and call to action</h2>
<form method="post" action="/plans/${p.id}/caption" class="stack">${csrfField(ctx.csrf)}
<label for="caption">Caption</label><textarea id="caption" name="caption" maxlength="2200">${esc(idea.caption)}</textarea>
<button type="submit">Save caption</button></form>
<p class="small"><strong>CTA:</strong> ${esc(idea.cta)}</p>
<div class="row"><form method="post" action="/plans/${p.id}/rewrite" class="inline">${csrfField(ctx.csrf)}<input type="hidden" name="part" value="caption"><button type="submit">Rewrite caption</button></form>
<form method="post" action="/plans/${p.id}/rewrite" class="inline">${csrfField(ctx.csrf)}<input type="hidden" name="part" value="cta"><button type="submit">Rewrite CTA</button></form></div>
<h2>Suggested posting slot</h2>
<p>${esc(slotHours)} local time (${esc(TZ(user))}). ${esc(idea.slot.reasoning)}</p>
<h2>Schedule a reminder</h2>
${published ? '<p class="muted">This plan is published and linked.</p>' : `<div class="card"><form method="post" action="/plans/${p.id}/schedule" class="stack">${csrfField(ctx.csrf)}
<label for="when">Reminder time (${esc(TZ(user))})</label>
<input id="when" name="when" type="datetime-local" required value="${esc(formatLocalDateTime(Date.now() + DAY, TZ(user)).slice(0, 11) + '18:30')}">
<p class="small muted">Reelwave sends an in-app reminder only. It never posts to Instagram. Within ${MAX_SCHEDULE_DAYS} days.</p>
<button class="primary" type="submit">${p.scheduled_for ? 'Reschedule' : 'Schedule reminder'}</button></form>
<p class="small">Current: ${esc(slotNext)}</p>
<form method="post" action="/plans/${p.id}/cancel" class="inline">${csrfField(ctx.csrf)}<button class="danger" type="submit">Cancel plan</button></form></div>`}
<h2>Link the published Reel</h2>
<div class="card"><form method="post" action="/plans/${p.id}/published" class="stack">${csrfField(ctx.csrf)}
<label for="link">Instagram Reel link</label><input id="link" name="link" type="url" required placeholder="https://www.instagram.com/reel/…">
<button type="submit">Link to this trend</button></form></div>` });
}

export function plannerPage(ctx: Ctx): string {
  const user = ctx.user!;
  const tz = user.time_zone;
  const plans = listPlans(ctx.db, user.id);
  const scheduled = plans.filter((p) => p.status === 'scheduled' && p.scheduled_for !== null);
  const dayKey = (t: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const cells: string[] = [];
  for (let i = 0; i < 7; i++) {
    const day = ctx.now + i * DAY;
    const key = dayKey(day);
    const label = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric' }).format(new Date(day));
    const items = scheduled.filter((p) => dayKey(p.scheduled_for as number) === key);
    const links = items.map((p) => `<a href="/plans/${p.id}">${esc(formatLocalDateTime(p.scheduled_for as number, tz).slice(11))} ${esc(p.format)}</a>`).join('<br>');
    cells.push(`<div class="day" aria-label="${esc(label)}"><b>${esc(label)}</b>${links}</div>`);
  }
  const week = cells.join('');
  const items = plans.map((p) => {
    const when = p.scheduled_for !== null ? formatHumanTime(p.scheduled_for, tz) : 'Not scheduled';
    return `<li id="plan-${p.id}"><a href="/plans/${p.id}">${esc(p.title)}</a> <span class="chip">${esc(p.status)}</span><br><span class="small muted">${esc(when)}</span></li>`;
  }).join('');
  const saved = ctx.db.prepare(`SELECT a.id, t.title FROM alerts a JOIN trends t ON t.id = a.trend_id AND t.user_id = a.user_id
    WHERE a.user_id = ? AND a.state = 'saved' AND NOT EXISTS (SELECT 1 FROM plans p WHERE p.alert_id = a.id) ORDER BY a.created_at DESC`).all(user.id) as Array<{ id: string; title: string }>;
  const savedHtml = saved.length ? `<h2>Saved trends</h2><ul class="clean">${saved.map((s) => `<li><a href="/alerts/${s.id}">${esc(s.title)}</a> <form method="post" action="/alerts/${s.id}/plan" class="inline">${csrfField(ctx.csrf)}<button type="submit">Make my Reel</button></form></li>`).join('')}</ul>` : '';
  return layout({ title: 'Planner', user, active: 'planner', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<h1>Planner</h1>
${savedHtml}
<p class="muted small">Reminders and manual Instagram handoff. Reelwave never posts or uses in-app music for you.</p>
<h2>Next 7 days</h2>
<div class="week">${week}</div>
<h2>All plans</h2>
<div class="card"><ul class="clean">${items || '<li class="muted">No plans yet. Open an alert on Today and tap Make my Reel.</li>'}</ul>
<p class="small"><a href="/planner.ics">Export calendar (.ics)</a></p></div>
` });
}

export function settingsPage(ctx: Ctx, metaConfigured: boolean): string {
  const user = ctx.user!;
  const conn = ctx.db.prepare('SELECT username, account_type, status, scopes, connected_at FROM ig_connections WHERE user_id = ?').get(user.id) as { username: string; account_type: string | null; status: string; scopes: string; connected_at: number } | undefined;
  const connection = user.mode === 'demo'
    ? `<p>Demo sandbox. Instagram connection is disabled here.</p>`
    : conn
      ? `<p>Connected as <strong>@${esc(conn.username)}</strong> (${esc(conn.account_type ?? 'account')}). Status: ${esc(conn.status)}. Scopes: ${esc(conn.scopes)}.</p>
<form method="post" action="/account/disconnect" class="inline">${csrfField(ctx.csrf)}<button type="submit">Disconnect and erase token</button></form>
${conn.status !== 'connected' ? '<p class="state">Reconnect is needed.</p>' : ''}`
      : metaConfigured
        ? '<p>Not connected.</p><a class="btn primary" href="/auth/instagram/start">Connect Instagram</a>'
        : '<p class="state">Instagram connection is not configured on this instance. Use the demo or CSV import.</p>';
  const notifs = notificationsFor(ctx.db, user.id, 10);
  return layout({ title: 'Settings', user, active: 'settings', csrf: ctx.csrf, notice: ctx.url.searchParams.get('notice'), body: `
<h1>Settings</h1>
<h2>Instagram</h2>
<div class="card">${connection}</div>
<h2>Alerts and niche</h2>
<div class="card"><form method="post" action="/settings" class="stack">${csrfField(ctx.csrf)}
<label for="niche">Niche</label><select id="niche" name="niche">${['outdoor', 'stationery', 'fitness'].map((n) => `<option value="${n}"${user.niche === n ? ' selected' : ''}>${n}</option>`).join('')}</select>
<label for="region">Trend region (ISO country code)</label><input id="region" name="region" type="text" maxlength="2" pattern="[A-Za-z]{2}" value="${esc(user.region)}">
<label for="tz">Time zone (IANA)</label><input id="tz" name="time_zone" type="text" maxlength="64" value="${esc(user.time_zone)}" required>
<label for="mult">Alert when pace is at least this many times the earlier pace</label><input id="mult" name="alert_min_multiple" type="number" min="1.25" max="10" step="0.25" value="${user.alert_min_multiple}">
<label for="cap">Daily alert cap</label><input id="cap" name="daily_alert_cap" type="number" min="0" max="20" value="${user.daily_alert_cap}">
<label for="film">Filming minutes available</label><input id="film" name="film_minutes" type="number" min="5" max="240" value="${user.film_minutes}">
<label for="style">Style</label><select id="style" name="style">${['playful', 'deadpan', 'calm'].map((s) => `<option value="${s}"${user.style === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
<label for="audience">Audience</label><input id="audience" name="audience" type="text" maxlength="80" value="${esc(user.audience)}">
<button class="primary" type="submit">Save settings</button></form></div>
<h2>Your data</h2>
<div class="card row">
<a class="btn" href="/account/export.json">Export JSON</a>
<form method="post" action="/account/delete" class="inline">${csrfField(ctx.csrf)}<button class="danger" type="submit">Delete my Reelwave data</button></form>
</div>
<h2>Recent notifications</h2>
<ul class="clean">${notifs.map((n) => `<li><strong>${esc(n.title)}</strong><br><span class="small muted">${esc(n.body)}</span></li>`).join('') || '<li class="muted">None yet.</li>'}</ul>
` });
}

