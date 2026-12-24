import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../src/config.ts';
import { randomBytes } from 'node:crypto';

const key = randomBytes(32).toString('base64');
const session = randomBytes(32).toString('hex');

test('production fails closed without https, session secret or token key', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', BASE_URL: 'https://x.example' }), ConfigError);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', BASE_URL: 'http://x.example', SESSION_SECRET: session, TOKEN_ENCRYPTION_KEY: key }), /https/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', BASE_URL: 'https://x.example', SESSION_SECRET: 'short', TOKEN_ENCRYPTION_KEY: key }), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', BASE_URL: 'https://x.example', SESSION_SECRET: session, TOKEN_ENCRYPTION_KEY: 'AAAA' }), /32 bytes/);
});

test('token key must differ from the session secret', () => {
  const same = Buffer.from(session, 'utf8').subarray(0, 32).toString('base64');
  assert.throws(() => loadConfig({ NODE_ENV: 'production', BASE_URL: 'https://x.example', SESSION_SECRET: Buffer.from(same, 'base64').toString('utf8'), TOKEN_ENCRYPTION_KEY: same }));
});

test('Meta credentials require a token key and produce a server-side redirect URI', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'development', META_APP_ID: '1', META_APP_SECRET: 's' }), /TOKEN_ENCRYPTION_KEY/);
  const c = loadConfig({ NODE_ENV: 'development', BASE_URL: 'https://reel.example', META_APP_ID: '1', META_APP_SECRET: 's', TOKEN_ENCRYPTION_KEY: key });
  assert.equal(c.meta!.redirectUri, 'https://reel.example/auth/instagram/callback');
  assert.deepEqual(c.meta!.scopes, ['instagram_business_basic', 'instagram_business_manage_insights']);
  assert.equal(c.meta!.apiVersion, 'v27.0');
});

test('publishing scope is requested only when explicitly enabled', () => {
  const c = loadConfig({ NODE_ENV: 'development', META_APP_ID: '1', META_APP_SECRET: 's', TOKEN_ENCRYPTION_KEY: key, META_ENABLE_PUBLISHING: 'true' });
  assert.ok(c.meta!.scopes.includes('instagram_business_content_publish'));
});

test('no Meta credentials means the Instagram connection reports unconfigured, not simulated', () => {
  const c = loadConfig({ NODE_ENV: 'development' });
  assert.equal(c.meta, null);
});
