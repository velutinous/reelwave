// Instagram API with Instagram Login client. Server-side only. Endpoints verified against Meta docs (see docs/META_SETUP.md).
// Tokens are never logged; errors are passed through redact().
import { redact, parseSignedRequest } from '../core/crypto.ts';

export type FetchLike = typeof fetch;

export class MetaError extends Error {
  readonly code: 'http' | 'network' | 'shape';
  constructor(message: string, code: 'http' | 'network' | 'shape') {
    super(redact(message));
    this.code = code;
  }
}

export function authorizeUrl(opts: { appId: string; redirectUri: string; state: string; scopes: string[] }): string {
  const u = new URL('https://www.instagram.com/oauth/authorize');
  u.searchParams.set('client_id', opts.appId);
  u.searchParams.set('redirect_uri', opts.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', opts.scopes.join(','));
  u.searchParams.set('state', opts.state);
  return u.toString();
}

async function call(f: FetchLike, url: string | URL, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new MetaError('Could not reach Meta', 'network');
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new MetaError(`Meta returned a non-JSON response (HTTP ${res.status})`, 'shape');
  }
  if (!res.ok) {
    const msg = (body as { error?: { message?: string } })?.error?.message ?? `HTTP ${res.status}`;
    throw new MetaError(`Meta refused the request: ${msg}`, 'http');
  }
  return body;
}

export async function exchangeCodeForShortToken(
  f: FetchLike,
  o: { appId: string; appSecret: string; redirectUri: string; code: string },
): Promise<{ accessToken: string; userId: string }> {
  const body = new URLSearchParams({
    client_id: o.appId,
    client_secret: o.appSecret,
    grant_type: 'authorization_code',
    redirect_uri: o.redirectUri,
    code: o.code,
  });
  const json = (await call(f, 'https://api.instagram.com/oauth/access_token', { method: 'POST', body })) as { data?: Array<{ access_token?: string; user_id?: string | number }> };
  const first = json?.data?.[0];
  if (!first?.access_token || first.user_id === undefined) throw new MetaError('Unexpected token response shape', 'shape');
  return { accessToken: first.access_token, userId: String(first.user_id) };
}

export async function exchangeForLongLivedToken(f: FetchLike, o: { appSecret: string; shortToken: string }): Promise<{ accessToken: string; expiresInSeconds: number }> {
  const u = new URL('https://graph.instagram.com/access_token');
  u.searchParams.set('grant_type', 'ig_exchange_token');
  u.searchParams.set('client_secret', o.appSecret);
  u.searchParams.set('access_token', o.shortToken);
  const json = (await call(f, u)) as { access_token?: string; expires_in?: number };
  if (!json.access_token || typeof json.expires_in !== 'number') throw new MetaError('Unexpected long-lived token shape', 'shape');
  return { accessToken: json.access_token, expiresInSeconds: json.expires_in };
}

export async function refreshLongLivedToken(f: FetchLike, o: { token: string }): Promise<{ accessToken: string; expiresInSeconds: number }> {
  const u = new URL('https://graph.instagram.com/refresh_access_token');
  u.searchParams.set('grant_type', 'ig_refresh_token');
  u.searchParams.set('access_token', o.token);
  const json = (await call(f, u)) as { access_token?: string; expires_in?: number };
  if (!json.access_token || typeof json.expires_in !== 'number') throw new MetaError('Unexpected refresh response shape', 'shape');
  return { accessToken: json.access_token, expiresInSeconds: json.expires_in };
}

export type Profile = { userId: string; username: string; accountType: string | null };

export async function fetchProfile(f: FetchLike, o: { apiVersion: string; token: string }): Promise<Profile> {
  const u = new URL(`https://graph.instagram.com/${o.apiVersion}/me`);
  u.searchParams.set('fields', 'user_id,username,account_type');
  const json = (await call(f, u, { headers: { authorization: `Bearer ${o.token}` } })) as { user_id?: string | number; id?: string | number; username?: string; account_type?: string };
  const id = json.user_id ?? (json as { id?: string | number }).id;
  if (id === undefined || !json.username) throw new MetaError('Unexpected profile shape', 'shape');
  return { userId: String(id), username: json.username, accountType: json.account_type ?? null };
}

/** Meta callback signed_request (deauthorize and data deletion). */
export function verifyCallback(signedRequest: string, appSecret: string): { userId: string } | null {
  const data = parseSignedRequest(signedRequest, appSecret);
  const direct = data?.user_id;
  const nested = (data?.user as { id?: unknown } | undefined)?.id;
  const id = direct ?? nested;
  return typeof id === 'string' || typeof id === 'number' ? { userId: String(id) } : null;
}
