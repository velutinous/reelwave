// Minimal HTTP layer on node:http: routing, secure sessions (hashed tokens, HttpOnly cookies), CSRF and Origin checks,
// rate limits, security headers, bounded body parsing, and redacted logging.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db } from '../db/database.ts';
import type { Config } from '../config.ts';
import { hmacHex, randomToken, safeEqual, redact } from '../core/crypto.ts';
import { getUser, type UserRow } from '../app/store.ts';

export const SESSION_COOKIE = 'rw_session';
const SESSION_TTL_MS = 14 * 24 * 3_600_000;

export type Ctx = {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  url: URL;
  params: Record<string, string>;
  ip: string;
  form: URLSearchParams;
  db: Db;
  config: Config;
  now: number;
  sessionHash: string | null;
  user: UserRow | null;
  csrf: string;
  setCookies: string[];
};

export type Handler = (ctx: Ctx) => Promise<void> | void;
type Route = { method: string; re: RegExp; keys: string[]; group: 'default' | 'auth' | 'webhook' | 'static'; handler: Handler };

const routes: Route[] = [];
export function route(method: string, path: string, handler: Handler, group: Route['group'] = 'default'): void {
  const keys: string[] = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, group, handler });
}

const LIMITS: Record<Route['group'], { max: number; windowMs: number }> = {
  default: { max: 120, windowMs: 60_000 },
  auth: { max: 20, windowMs: 60_000 },
  webhook: { max: 60, windowMs: 60_000 },
  static: { max: 600, windowMs: 60_000 },
};
const buckets = new Map<string, { n: number; reset: number }>();

export function rateLimited(key: string, group: Route['group'], now: number): boolean {
  const lim = LIMITS[group];
  const k = `${group}:${key}`;
  const b = buckets.get(k);
  if (!b || b.reset < now) {
    buckets.set(k, { n: 1, reset: now + lim.windowMs });
    if (buckets.size > 10_000) buckets.clear();
    return false;
  }
  b.n++;
  return b.n > lim.max;
}

export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const first = typeof xff === 'string' ? xff.split(',')[0]?.trim() : undefined;
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function readCookie(req: IncomingMessage, name: string): string | null {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function sessionCookie(config: Config, token: string, maxAgeSec: number): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${config.cookieSecure ? '; Secure' : ''}`;
}

/** Loads (or creates) the server-side session. Only a hash of the token is stored. */
export function loadSession(ctx: Ctx, create: boolean): void {
  const token = readCookie(ctx.req, SESSION_COOKIE);
  if (token && token.length >= 40) {
    const hash = hmacHex(ctx.config.sessionSecret, token);
    const row = ctx.db.prepare('SELECT user_id, csrf, expires_at FROM sessions WHERE token_hash = ?').get(hash) as { user_id: string | null; csrf: string; expires_at: number } | undefined;
    if (row && row.expires_at > ctx.now) {
      ctx.sessionHash = hash;
      ctx.csrf = row.csrf;
      const user = row.user_id ? getUser(ctx.db, row.user_id) : null;
      ctx.user = user && (user.expires_at === null || user.expires_at > ctx.now) ? user : null;
      return;
    }
  }
  if (!create) return;
  newSession(ctx, null);
}

export function newSession(ctx: Ctx, userId: string | null): void {
  const token = randomToken(32);
  const hash = hmacHex(ctx.config.sessionSecret, token);
  const csrf = randomToken(24);
  ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(ctx.now);
  ctx.db.prepare('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash, userId, csrf, ctx.now, ctx.now + SESSION_TTL_MS);
  ctx.sessionHash = hash;
  ctx.csrf = csrf;
  ctx.user = userId ? getUser(ctx.db, userId) : null;
  ctx.setCookies.push(sessionCookie(ctx.config, token, SESSION_TTL_MS / 1000));
}

export function bindSessionUser(ctx: Ctx, userId: string | null): void {
  if (!ctx.sessionHash) return;
  ctx.db.prepare('UPDATE sessions SET user_id = ? WHERE token_hash = ?').run(userId, ctx.sessionHash);
  ctx.user = userId ? getUser(ctx.db, userId) : null;
}

export function endSession(ctx: Ctx): void {
  if (ctx.sessionHash) ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(ctx.sessionHash);
  ctx.sessionHash = null;
  ctx.user = null;
  ctx.setCookies.push(sessionCookie(ctx.config, '', 0));
}

export function securityHeaders(config: Config, res: ServerResponse, dynamic: boolean): void {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (dynamic) res.setHeader('Cache-Control', 'no-store');
  if (config.cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function send(ctx: Ctx, status: number, body: string, type = 'text/html; charset=utf-8'): void {
  ctx.res.statusCode = status;
  ctx.res.setHeader('Content-Type', type);
  if (ctx.setCookies.length) ctx.res.setHeader('Set-Cookie', ctx.setCookies);
  ctx.res.end(body);
}

export function redirect(ctx: Ctx, path: string): void {
  // Only same-site relative paths are allowed, which blocks open redirects.
  const safe = path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : '/';
  ctx.res.statusCode = 303;
  ctx.res.setHeader('Location', safe);
  if (ctx.setCookies.length) ctx.res.setHeader('Set-Cookie', ctx.setCookies);
  ctx.res.end();
}

export function verifyCsrf(ctx: Ctx): boolean {
  const origin = ctx.req.headers.origin;
  if (origin && origin !== ctx.config.baseUrl.origin) return false;
  const token = ctx.form.get('_csrf') ?? '';
  return ctx.csrf !== '' && safeEqual(token, ctx.csrf);
}

const MAX_BODY: Record<string, number> = { form: 64 * 1024, csv: 1_100_000 };

async function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}): void {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    safe[k] = /token|secret|cookie|authorization|signed|code|password/i.test(k) ? '[redacted]' : typeof v === 'string' ? redact(v) : v;
  }
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level, msg: redact(msg), ...safe }) + '\n');
}

export function matchRoute(method: string, path: string): { route: Route; params: Record<string, string> } | 'method' | null {
  let pathMatched = false;
  for (const r of routes) {
    const m = r.re.exec(path);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const params: Record<string, string> = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]!); });
    return { route: r, params };
  }
  return pathMatched ? 'method' : null;
}

export function createHandler(config: Config, db: Db, now: () => number = Date.now) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const t = now();
    const url = new URL(req.url ?? '/', 'http://local');
    const method = (req.method ?? 'GET').toUpperCase();
    const ip = clientIp(req, config.trustProxy);
    const isStatic = url.pathname.startsWith('/static/');
    const dynamic = !isStatic;
    securityHeaders(config, res, dynamic);
    const matched = matchRoute(method, url.pathname);
    if (matched === 'method') { res.statusCode = 405; res.end('Method not allowed'); return; }
    if (!matched) return notFound(res);
    const group = matched.route.group;
    if (rateLimited(ip, group, t)) {
      res.statusCode = 429;
      res.setHeader('Retry-After', '60');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(rateLimitPage());
      return;
    }
    let form = new URLSearchParams();
    if (method === 'POST') {
      const type = String(req.headers['content-type'] ?? '');
      if (!type.startsWith('application/x-www-form-urlencoded')) { res.statusCode = 415; res.end('Unsupported media type'); return; }
      const body = await readBody(req, url.pathname.endsWith('/import') ? MAX_BODY.csv! : MAX_BODY.form!);
      if (body === null) { res.statusCode = 413; res.end('Request too large'); return; }
      form = new URLSearchParams(body);
    }
    const ctx: Ctx = {
      req, res, method, url, params: matched.params, ip, form, db, config, now: t,
      sessionHash: null, user: null, csrf: '', setCookies: [],
    };
    try {
      if (!isStatic) loadSession(ctx, false);
      if (method === 'POST' && !url.pathname.startsWith('/webhooks/') && !verifyCsrf(ctx)) {
        if (!ctx.sessionHash) {
          // A POST with no session (expired or first visit) is redirected to the landing page rather than trusted.
          return redirect(ctx, '/?notice=session');
        }
        res.statusCode = 403;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html><meta charset="utf-8"><title>Request blocked</title><p>This form expired or came from another site. Go back and try again.</p>');
        return;
      }
      ctx.params = matched.params;
      await matched.route.handler(ctx);
    } catch (e) {
      log('error', 'request failed', { path: url.pathname, error: e instanceof Error ? e.message : String(e) });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html><meta charset="utf-8"><title>Something went wrong</title><p>Something went wrong. Please try again in a moment.</p>');
      }
    }
  };
}

function notFound(res: ServerResponse): void {
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><title>Not found</title><p>Page not found. <a href="/">Back to Reelwave</a></p>');
}

function rateLimitPage(): string {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Slow down</title><p>Too many requests. Wait a minute and try again.</p>';
}

export { routes };

/** Test helper: clears the in-memory rate-limit buckets. */
export function resetRateLimitsForTests(): void {
  buckets.clear();
}
