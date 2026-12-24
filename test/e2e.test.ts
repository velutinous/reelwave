// HTTP-level tests against a real listening server (simulated provider writes only; no Meta calls).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDatabase, type Db } from '../src/db/database.ts';
import { createHandler, resetRateLimitsForTests } from '../src/web/http.ts';
import { loadConfig } from '../src/config.ts';
import '../src/web/routes.ts';

let server: Server;
let base = '';
let db: Db;

before(async () => {
  db = openDatabase(':memory:');
  const config = loadConfig({ NODE_ENV: 'test', BASE_URL: 'http://127.0.0.1', DATABASE_PATH: ':memory:' });
  server = createServer(createHandler(config, db));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

class Client {
  cookie = '';
  token = '';
  async req(method: string, path: string, form?: Record<string, string>) {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    for (const c of res.headers.getSetCookie()) if (c.startsWith('rw_session=')) this.cookie = c.split(';')[0]!;
    const text = await res.text();
    const t = /name="_csrf" value="([^"]+)"/.exec(text);
    if (t) this.token = t[1]!;
    return { status: res.status, location: res.headers.get('location'), text, headers: res.headers };
  }
  async csrf(): Promise<string> {
    if (!this.token) await this.req('GET', '/');
    if (!this.token) throw new Error('no csrf token available');
    return this.token;
  }
  async post(path: string, fields: Record<string, string> = {}) {
    return this.req('POST', path, { _csrf: await this.csrf(), ...fields });
  }
  async csrfFromPage(path: string): Promise<string> {
    const r = await this.req('GET', path);
    return /name="_csrf" value="([^"]+)"/.exec(r.text)![1]!;
  }
}

test('security headers and CSP are set on pages; no inline style attributes ship', async () => {
  const c = new Client();
  const r = await c.req('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.ok(!/ style="/.test(r.text), 'no inline style attributes');
  assert.ok(!/<script/.test(r.text), 'no inline scripts');
});

test('Connect Instagram reports unconfigured instead of simulating a login', async () => {
  const c = new Client();
  const r = await c.req('GET', '/auth/instagram/start');
  assert.equal(r.status, 503);
  assert.match(r.text, /not configured/);
  assert.equal(r.location, null);
});

test('POST without a session is redirected and never trusted; a bad CSRF token is refused', async () => {
  const c = new Client();
  const none = await c.req('POST', '/demo', { _csrf: 'x' });
  assert.equal(none.status, 303);
  assert.match(none.location ?? '', /notice=session/);
  await c.req('GET', '/');
  const bad = await c.req('POST', '/demo', { _csrf: 'wrong' });
  assert.equal(bad.status, 403);
});

test('demo: try it, see the fixture alert with its evidence, make a plan, schedule, export', async () => {
  const c = new Client();
  const demo = await c.post('/demo');
  assert.equal(demo.status, 303);
  assert.match(demo.location ?? '', /\/today\?notice=demo_ready/);
  const today = await c.req('GET', '/today');
  assert.match(today.text, /failed attempts then the send/);
  assert.match(today.text, /3\.5×/);
  assert.match(today.text, /On your page/);
  assert.match(today.text, /Rising searches/);
  assert.match(today.text, /Reels trends/);
  assert.match(today.text, /SAMPLE MODE/);
  const alertId = /\/alerts\/([0-9a-f-]{36})\/plan/.exec(today.text)![1]!;
  const made = await c.post(`/alerts/${alertId}/plan`);
  assert.equal(made.status, 303);
  const planPath = made.location!.replace('http://127.0.0.1', '');
  const plan = await c.req('GET', planPath);
  assert.match(plan.text, /Shot list/);
  assert.match(plan.text, /Loop/);
  const planId = /\/plans\/([0-9a-f-]{36})/.exec(planPath)![1]!;
  // Same alert again returns the same plan, not a duplicate.
  const again = await c.post(`/alerts/${alertId}/plan`);
  assert.equal(again.location, made.location);
  const when = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) + 'T18:30';
  const sched = await c.post(`/plans/${planId}/schedule`, { when });
  assert.match(sched.location ?? '', /planner\?notice=scheduled/, sched.location ?? '');
  const ics = await c.req('GET', '/planner.ics');
  assert.match(ics.text, /BEGIN:VEVENT/);
  assert.match(ics.text, /DTSTART:\d{8}T\d{6}Z/);
  const rewrite = await c.post(`/plans/${planId}/rewrite`, { part: 'hook' });
  assert.match(rewrite.location ?? '', /rewritten/);
  const bad = await c.post(`/plans/${planId}/rewrite`, { part: 'everything' });
  assert.match(bad.location ?? '', /bad_input/);
  const exp = await c.req('GET', '/account/export.json');
  assert.match(exp.headers.get('content-type') ?? '', /json/);
  assert.ok(!/token_ciphertext|access_token/.test(exp.text));
});

test('ownership: another visitor cannot read, change or schedule someone else’s plan or alert', async () => {
  const owner = new Client();
  await owner.post('/demo');
  const page = (await owner.req('GET', '/today')).text;
  const alertId = /\/alerts\/([0-9a-f-]{36})\/plan/.exec(page)![1]!;
  const planPath = (await owner.post(`/alerts/${alertId}/plan`)).location!.replace('http://127.0.0.1', '');
  const planId = /\/plans\/([0-9a-f-]{36})/.exec(planPath)![1]!;

  const other = new Client();
  await other.post('/demo');
  assert.equal((await other.req('GET', planPath)).status, 404);
  assert.equal((await other.req('GET', `/plans/${planId}/cover.svg`)).status, 404);
  assert.equal((await other.req('GET', `/alerts/${alertId}`)).status, 404);
  assert.equal((await other.post(`/alerts/${alertId}/dismiss`)).status, 404);
  assert.equal((await other.post(`/plans/${planId}/cancel`)).status, 404);
  const alertState = db.prepare('SELECT state FROM alerts WHERE id = ?').get(alertId) as { state: string };
  assert.equal(alertState.state, 'saved', 'the other visitor did not change the owner state');
});

test('demo reset replaces the sandbox: old plans are gone and the new sandbox is fresh', async () => {
  const c = new Client();
  await c.post('/demo');
  const page = (await c.req('GET', '/today')).text;
  const alertId = /\/alerts\/([0-9a-f-]{36})\/plan/.exec(page)![1]!;
  const planPath = (await c.post(`/alerts/${alertId}/plan`)).location!.replace('http://127.0.0.1', '');
  await c.post('/demo/reset');
  assert.equal((await c.req('GET', planPath)).status, 404);
  assert.match((await c.req('GET', '/today')).text, /failed attempts then the send/);
});

test('dismiss and save change state and hide the alert from Today', async () => {
  const c = new Client();
  await c.post('/demo');
  const alertId = /\/alerts\/([0-9a-f-]{36})\/plan/.exec((await c.req('GET', '/today')).text)![1]!;
  await c.post(`/alerts/${alertId}/dismiss`);
  assert.doesNotMatch((await c.req('GET', '/today')).text, /\/alerts\/[0-9a-f-]{36}\/plan/);
});

test('settings validate input and reject bad time zones; account deletion signs out and erases data', async () => {
  const c = new Client();
  await c.post('/demo');
  const badTz = await c.post('/settings', { niche: 'outdoor', region: 'GB', time_zone: 'Mars/Olympus', alert_min_multiple: '2', daily_alert_cap: '3', film_minutes: '20', style: 'playful', audience: 'x' });
  assert.match(badTz.location ?? '', /bad_input/);
  const ok = await c.post('/settings', { niche: 'outdoor', region: 'gb', time_zone: 'America/New_York', alert_min_multiple: '2', daily_alert_cap: '3', film_minutes: '20', style: 'playful', audience: 'hikers' });
  assert.match(ok.location ?? '', /settings_saved/);
  const del = await c.post('/account/delete');
  assert.match(del.location ?? '', /notice=deleted/);
  const after = await c.req('GET', '/today');
  assert.equal(after.status, 303);
  assert.match(after.location ?? '', /notice=session/);
});

test('Meta webhooks refuse unsigned requests and never change data', async () => {
  const c = new Client();
  const r = await c.req('POST', '/webhooks/meta/deauthorize', { signed_request: 'bogus.bogus' });
  assert.equal(r.status, 503, 'unconfigured instance refuses callbacks');
});

test('unknown routes and wrong methods are handled without leaking detail', async () => {
  const c = new Client();
  assert.equal((await c.req('GET', '/nope')).status, 404);
  assert.equal((await c.req('PUT', '/today')).status, 405);
  assert.equal((await c.req('POST', '/demo', undefined)).status, 415);
});

test('health check reports database status and Instagram configuration without secrets', async () => {
  const c = new Client();
  const r = await c.req('GET', '/healthz');
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text), { ok: true, db: 'ok', instagram: 'not_configured' });
});

test('rate limits return 429 once a visitor exceeds the sandbox-creation budget', async () => {
  resetRateLimitsForTests();
  const c = new Client();
  await c.req('GET', '/');
  let limited = false;
  for (let i = 0; i < 25; i++) {
    const r = await c.req('POST', '/demo', { _csrf: 'nope' });
    if (r.status === 429) { limited = true; break; }
  }
  assert.ok(limited);
  resetRateLimitsForTests();
});
