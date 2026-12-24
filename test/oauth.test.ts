import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDatabase } from '../src/db/database.ts';
import { startConnect, completeConnect, handleDeauthorize, handleDataDeletion, refreshExpiring, disconnect } from '../src/app/instagram-flow.ts';
import { loadConfig } from '../src/config.ts';
import { createHmac } from 'node:crypto';
import type { Db } from '../src/db/database.ts';

const NOW = Date.UTC(2026, 4, 10, 12, 0);
const key = randomBytes(32);
const config = loadConfig({ NODE_ENV: 'test', BASE_URL: 'https://reel.example', DATABASE_PATH: ':memory:', META_APP_ID: '1234', META_APP_SECRET: 'app-secret-test', TOKEN_ENCRYPTION_KEY: key.toString('base64') });
const meta = config.meta!;

type Route = (url: URL) => unknown;
function fakeMeta(opts: { accountType?: string; failProfile?: boolean } = {}) {
  const calls: string[] = [];
  const routes: Record<string, Route> = {
    'api.instagram.com/oauth/access_token': () => ({ data: [{ access_token: 'SHORT-TOKEN-XYZ', user_id: 777 }] }),
    'graph.instagram.com/access_token': () => ({ access_token: 'LONG-TOKEN-ABC', token_type: 'bearer', expires_in: 5184000 }),
    'graph.instagram.com/v27.0/me': () => opts.failProfile ? { error: { message: 'token invalid LONG-TOKEN-ABC' } } : { user_id: '777', username: 'creator_fictional', account_type: opts.accountType ?? 'CREATOR' },
    'graph.instagram.com/refresh_access_token': () => ({ error: { message: 'nope' } }),
  };
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const k = url.host + url.pathname;
    calls.push(k);
    const body = routes[k];
    if (!body) return new Response('{}', { status: 404 });
    const data = body(url);
    const status = (data as { error?: unknown }).error ? 400 : 200;
    void init;
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { f, calls };
}

function setup(): Db { return openDatabase(':memory:'); }

test('authorization URL is server-built with a fresh single-use state and least-privilege scopes', () => {
  const d = setup();
  const url = new URL(startConnect(d, { sessionHash: 'sess-1', meta, now: NOW }));
  assert.equal(url.host, 'www.instagram.com');
  assert.equal(url.searchParams.get('scope'), 'instagram_business_basic,instagram_business_manage_insights');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://reel.example/auth/instagram/callback');
  assert.ok((url.searchParams.get('state') ?? '').length >= 40);
});

test('happy path: code exchange, long-lived token stored encrypted, live user created', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's1', meta, now: NOW })).searchParams.get('state')!;
  const { f, calls } = fakeMeta();
  const out = await completeConnect(d, { sessionHash: 's1', sessionUserId: null, state, code: 'CODE', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(out.kind, 'connected');
  assert.equal(calls.length, 3);
  const row = d.prepare('SELECT token_ciphertext, username, status FROM ig_connections').get() as { token_ciphertext: Uint8Array; username: string; status: string };
  assert.equal(row.username, 'creator_fictional');
  assert.equal(row.status, 'connected');
  assert.ok(!Buffer.from(row.token_ciphertext).toString('utf8').includes('LONG-TOKEN'), 'token is not stored in plaintext');
});

test('state is single-use: replaying the same callback is refused', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's1', meta, now: NOW })).searchParams.get('state')!;
  const { f } = fakeMeta();
  await completeConnect(d, { sessionHash: 's1', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  const replay = await completeConnect(d, { sessionHash: 's1', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(replay.kind, 'invalid_state');
});

test('state is bound to the browser session that started the flow', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 'victim', meta, now: NOW })).searchParams.get('state')!;
  const { f } = fakeMeta();
  const out = await completeConnect(d, { sessionHash: 'attacker', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(out.kind, 'invalid_state');
});

test('expired state is refused', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  const { f } = fakeMeta();
  const out = await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW + 11 * 60_000, fetch: f });
  assert.equal(out.kind, 'invalid_state');
});

test('denial: the user cancels at Meta, nothing is exchanged or stored', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  const { f, calls } = fakeMeta();
  const out = await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: null, error: 'access_denied', meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(out.kind, 'denied');
  assert.equal(calls.length, 0);
  assert.equal((d.prepare('SELECT COUNT(*) AS n FROM ig_connections').get() as { n: number }).n, 0);
});

test('personal accounts are explained and not connected', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  const { f } = fakeMeta({ accountType: 'PERSONAL' });
  const out = await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(out.kind, 'personal_account');
  assert.equal((d.prepare('SELECT COUNT(*) AS n FROM ig_connections').get() as { n: number }).n, 0);
});

test('an Instagram account already linked to another user is refused', async () => {
  const d = setup();
  const s1 = new URL(startConnect(d, { sessionHash: 'a', meta, now: NOW })).searchParams.get('state')!;
  const s2 = new URL(startConnect(d, { sessionHash: 'b', meta, now: NOW })).searchParams.get('state')!;
  const { f } = fakeMeta();
  await completeConnect(d, { sessionHash: 'a', sessionUserId: null, state: s1, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  const out = await completeConnect(d, { sessionHash: 'b', sessionUserId: null, state: s2, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(out.kind, 'already_connected');
});

test('provider errors are redacted and never include the token', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  const { f } = fakeMeta({ failProfile: true });
  const out = await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: f });
  assert.equal(out.kind, 'error');
  assert.ok(!JSON.stringify(out).includes('LONG-TOKEN'));
});

test('demo sandboxes cannot connect Instagram', async () => {
  const d = setup();
  const demo = d.prepare(`INSERT INTO users (id, mode, display_name, created_at) VALUES ('demo-1', 'demo', 'x', ?)`).run(NOW);
  void demo;
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  const out = await completeConnect(d, { sessionHash: 's', sessionUserId: 'demo-1', state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: fakeMeta().f });
  assert.equal(out.kind, 'demo_session');
});

test('Meta callbacks: signed requests are verified; forged ones change nothing', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: fakeMeta().f });
  const payload = Buffer.from(JSON.stringify({ user_id: '777' })).toString('base64url');
  const good = `${createHmac('sha256', meta.appSecret).update(payload).digest('base64url')}.${payload}`;
  const forged = `${createHmac('sha256', 'attacker').update(payload).digest('base64url')}.${payload}`;
  assert.equal(handleDeauthorize(d, forged, meta.appSecret, NOW), false);
  assert.equal(handleDeauthorize(d, good, meta.appSecret, NOW), true);
  const row = d.prepare('SELECT status, token_ciphertext FROM ig_connections').get() as { status: string; token_ciphertext: unknown };
  assert.equal(row.status, 'revoked');
  assert.equal(row.token_ciphertext, null);
});

test('data deletion callback removes the linked Reelwave account', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: fakeMeta().f });
  const payload = Buffer.from(JSON.stringify({ user_id: '777' })).toString('base64url');
  const good = `${createHmac('sha256', meta.appSecret).update(payload).digest('base64url')}.${payload}`;
  const out = handleDataDeletion(d, good, meta.appSecret);
  assert.ok(out?.confirmationCode);
  assert.equal((d.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 0);
});

test('token refresh failure marks the connection expired without leaking the token', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: fakeMeta().f });
  const res = await refreshExpiring(d, key, NOW + 55 * 86_400_000, fakeMeta().f);
  assert.equal(res.failed, 1);
  const row = d.prepare('SELECT status, last_error FROM ig_connections').get() as { status: string; last_error: string };
  assert.equal(row.status, 'expired');
  assert.ok(!row.last_error.includes('LONG-TOKEN'));
});

test('disconnect erases the stored token', async () => {
  const d = setup();
  const state = new URL(startConnect(d, { sessionHash: 's', meta, now: NOW })).searchParams.get('state')!;
  const out = await completeConnect(d, { sessionHash: 's', sessionUserId: null, state, code: 'C', error: null, meta, tokenKey: key, now: NOW, fetch: fakeMeta().f });
  if (out.kind !== 'connected') assert.fail('expected connection');
  disconnect(d, out.userId, NOW);
  const row = d.prepare('SELECT status, token_ciphertext FROM ig_connections').get() as { status: string; token_ciphertext: unknown };
  assert.equal(row.status, 'revoked');
  assert.equal(row.token_ciphertext, null);
});
