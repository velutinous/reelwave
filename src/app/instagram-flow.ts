// Server-side Connect Instagram flow: single-use state bound to the browser session, denial, code exchange,
// long-lived token storage (encrypted), reconnect, disconnect, Meta callbacks and token refresh.
import type { Db } from '../db/database.ts';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { encryptSecret, decryptSecret, redact } from '../core/crypto.ts';
import { authorizeUrl, exchangeCodeForShortToken, exchangeForLongLivedToken, fetchProfile, refreshLongLivedToken, verifyCallback, MetaError, type FetchLike } from '../instagram/meta.ts';
import type { MetaConfig } from '../config.ts';
import { createUser, getUser } from './store.ts';
import { DAY } from '../core/time.ts';

export const STATE_TTL_MS = 10 * 60_000;
export const CREATOR_ACCOUNT_TYPES = new Set(['CREATOR', 'MEDIA_CREATOR', 'BUSINESS']);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function startConnect(db: Db, o: { sessionHash: string; meta: MetaConfig; now: number }): string {
  const state = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM oauth_states WHERE expires_at < ? OR used_at IS NOT NULL').run(o.now);
  db.prepare('INSERT INTO oauth_states (state_hash, session_hash, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(state), o.sessionHash, o.now, o.now + STATE_TTL_MS);
  return authorizeUrl({ appId: o.meta.appId, redirectUri: o.meta.redirectUri, state, scopes: o.meta.scopes });
}

export type ConnectOutcome =
  | { kind: 'connected'; userId: string; username: string; created: boolean }
  | { kind: 'denied' }
  | { kind: 'invalid_state' }
  | { kind: 'personal_account' }
  | { kind: 'already_connected' }
  | { kind: 'demo_session' }
  | { kind: 'error'; message: string };

export async function completeConnect(db: Db, o: {
  sessionHash: string; sessionUserId: string | null; state: string | null; code: string | null; error: string | null;
  meta: MetaConfig; tokenKey: Buffer; now: number; fetch?: FetchLike;
}): Promise<ConnectOutcome> {
  if (!o.state) return { kind: 'invalid_state' };
  // Single-use: the state is consumed atomically, and only by the browser session that started the flow.
  const used = db.prepare(`UPDATE oauth_states SET used_at = ? WHERE state_hash = ? AND session_hash = ? AND used_at IS NULL AND expires_at > ?`)
    .run(o.now, sha256(o.state), o.sessionHash, o.now);
  if (Number(used.changes) !== 1) return { kind: 'invalid_state' };
  if (o.error) return { kind: 'denied' };
  if (!o.code) return { kind: 'error', message: 'Meta did not return a code.' };
  if (o.sessionUserId) {
    const current = getUser(db, o.sessionUserId);
    if (current?.mode === 'demo') return { kind: 'demo_session' };
  }
  const f = o.fetch ?? fetch;
  let secrets: string[] = [o.code, o.meta.appSecret];
  try {
    const short = await exchangeCodeForShortToken(f, { appId: o.meta.appId, appSecret: o.meta.appSecret, redirectUri: o.meta.redirectUri, code: o.code });
    secrets.push(short.accessToken);
    const long = await exchangeForLongLivedToken(f, { appSecret: o.meta.appSecret, shortToken: short.accessToken });
    secrets.push(long.accessToken);
    const profile = await fetchProfile(f, { apiVersion: o.meta.apiVersion, token: long.accessToken });
    if (!CREATOR_ACCOUNT_TYPES.has(profile.accountType ?? '')) return { kind: 'personal_account' };
    const taken = db.prepare('SELECT user_id FROM ig_connections WHERE ig_user_id = ?').get(profile.userId) as { user_id: string } | undefined;
    if (taken && taken.user_id !== o.sessionUserId) return { kind: 'already_connected' };

    let userId = o.sessionUserId && getUser(db, o.sessionUserId) ? o.sessionUserId : null;
    let created = false;
    if (!userId) {
      userId = createUser(db, { mode: 'live', displayName: profile.username, now: o.now }).id;
      created = true;
    }
    const cipher = encryptSecret(long.accessToken, o.tokenKey);
    db.prepare(`INSERT INTO ig_connections (user_id, ig_user_id, username, account_type, scopes, token_ciphertext, token_expires_at, status, connected_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET ig_user_id = excluded.ig_user_id, username = excluded.username, account_type = excluded.account_type,
        scopes = excluded.scopes, token_ciphertext = excluded.token_ciphertext, token_expires_at = excluded.token_expires_at,
        status = 'connected', last_error = NULL, updated_at = excluded.updated_at`)
      .run(userId, profile.userId, profile.username, profile.accountType, o.meta.scopes.join(','), cipher, o.now + long.expiresInSeconds * 1000, o.now, o.now);
    return { kind: 'connected', userId, username: profile.username, created };
  } catch (e) {
    // Scrub any credential value that might be echoed back in a provider error message.
    let msg = e instanceof MetaError ? e.message : 'Connection failed. Try again.';
    for (const s of [...secrets].sort((a, b) => b.length - a.length)) if (s) msg = msg.split(s).join("[redacted]");
    return { kind: 'error', message: redact(msg) };
  }
}

export function disconnect(db: Db, userId: string, now: number): void {
  db.prepare(`UPDATE ig_connections SET token_ciphertext = NULL, token_expires_at = NULL, status = 'revoked', updated_at = ? WHERE user_id = ?`).run(now, userId);
}

/** Meta deauthorize callback: revoke and delete the stored token for that Instagram user. */
export function handleDeauthorize(db: Db, signedRequest: string, appSecret: string, now: number): boolean {
  const v = verifyCallback(signedRequest, appSecret);
  if (!v) return false;
  db.prepare(`UPDATE ig_connections SET token_ciphertext = NULL, token_expires_at = NULL, status = 'revoked', updated_at = ? WHERE ig_user_id = ?`).run(now, v.userId);
  return true;
}

/** Meta data-deletion callback: verified request deletes every row owned by the linked Reelwave account. */
export function handleDataDeletion(db: Db, signedRequest: string, appSecret: string): { confirmationCode: string } | null {
  const v = verifyCallback(signedRequest, appSecret);
  if (!v) return null;
  const row = db.prepare('SELECT user_id FROM ig_connections WHERE ig_user_id = ?').get(v.userId) as { user_id: string } | undefined;
  const code = randomUUID();
  if (row) db.prepare('DELETE FROM users WHERE id = ?').run(row.user_id);
  return { confirmationCode: code };
}

/** Refresh long-lived tokens that expire within 7 days. Failures mark the connection expired, never leak the token. */
export async function refreshExpiring(db: Db, tokenKey: Buffer, now: number, f?: FetchLike): Promise<{ refreshed: number; failed: number }> {
  const rows = db.prepare(`SELECT user_id, token_ciphertext FROM ig_connections WHERE status = 'connected' AND token_expires_at < ?`).all(now + 7 * DAY) as Array<{ user_id: string; token_ciphertext: Uint8Array }>;
  let refreshed = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      const token = decryptSecret(Buffer.from(r.token_ciphertext), tokenKey);
      const next = await refreshLongLivedToken(f ?? fetch, { token });
      db.prepare(`UPDATE ig_connections SET token_ciphertext = ?, token_expires_at = ?, last_error = NULL, updated_at = ? WHERE user_id = ?`)
        .run(encryptSecret(next.accessToken, tokenKey), now + next.expiresInSeconds * 1000, now, r.user_id);
      refreshed++;
    } catch (e) {
      failed++;
      db.prepare(`UPDATE ig_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE user_id = ?`)
        .run(redact(e instanceof Error ? e.message : 'refresh failed').slice(0, 200), now, r.user_id);
    }
  }
  return { refreshed, failed };
}
