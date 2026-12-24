// Environment configuration. Fails closed in production when required secrets are missing.

export type MetaConfig = {
  appId: string;
  appSecret: string;
  apiVersion: string;
  redirectUri: string;
  scopes: string[];
};

export type Config = {
  env: 'development' | 'test' | 'production';
  port: number;
  baseUrl: URL;
  databasePath: string;
  cookieSecure: boolean;
  sessionSecret: Buffer;
  tokenKey: Buffer | null;
  meta: MetaConfig | null;
  demoTtlHours: number;
  trustProxy: boolean;
  enableRisingSearches: boolean;
};

export class ConfigError extends Error {}

export const DEFAULT_META_VERSION = 'v27.0';
export const BASIC_SCOPES = ['instagram_business_basic', 'instagram_business_manage_insights'];

function required(env: Record<string, string | undefined>, name: string, production: boolean): string | null {
  const v = env[name]?.trim();
  if (v) return v;
  if (production) throw new ConfigError(`${name} is required in production`);
  return null;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const mode = (env.NODE_ENV ?? 'development') as Config['env'];
  const production = mode === 'production';
  const baseRaw = env.BASE_URL?.trim() || 'http://localhost:3000';
  let baseUrl: URL;
  try {
    baseUrl = new URL(baseRaw);
  } catch {
    throw new ConfigError('BASE_URL must be an absolute URL');
  }
  if (production && baseUrl.protocol !== 'https:') {
    throw new ConfigError('BASE_URL must use https in production');
  }

  const sessionRaw = required(env, 'SESSION_SECRET', production);
  if (production && (sessionRaw as string).length < 32) {
    throw new ConfigError('SESSION_SECRET must be at least 32 characters');
  }
  const sessionSecret = sessionRaw ? Buffer.from(sessionRaw, 'utf8') : Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

  const tokenRaw = required(env, 'TOKEN_ENCRYPTION_KEY', production);
  let tokenKey: Buffer | null = null;
  if (tokenRaw) {
    const k = Buffer.from(tokenRaw, 'base64');
    if (k.length !== 32) throw new ConfigError('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
    if (sessionRaw && k.equals(Buffer.from(sessionRaw, 'utf8'))) {
      throw new ConfigError('TOKEN_ENCRYPTION_KEY must differ from SESSION_SECRET');
    }
    tokenKey = k;
  }

  let meta: MetaConfig | null = null;
  if (env.META_APP_ID?.trim() || env.META_APP_SECRET?.trim()) {
    const appId = required(env, 'META_APP_ID', true) as string;
    const appSecret = required(env, 'META_APP_SECRET', true) as string;
    const apiVersion = env.META_API_VERSION?.trim() || DEFAULT_META_VERSION;
    if (!/^v\d+\.\d+$/.test(apiVersion)) throw new ConfigError('META_API_VERSION must look like v27.0');
    const redirectUri = new URL('/auth/instagram/callback', baseUrl).toString();
    meta = { appId, appSecret, apiVersion, redirectUri, scopes: [...BASIC_SCOPES] };
    if (env.META_ENABLE_PUBLISHING === 'true') meta.scopes.push('instagram_business_content_publish');
  } else if (production) {
    // Instagram connection is optional for a demo-only instance, but say so explicitly.
  }

  if (tokenKey === null && meta !== null) {
    throw new ConfigError('TOKEN_ENCRYPTION_KEY is required when Meta credentials are configured');
  }

  return {
    env: mode,
    port: Number(env.PORT ?? 3000),
    baseUrl,
    databasePath: env.DATABASE_PATH?.trim() || 'data/reelwave.sqlite',
    cookieSecure: baseUrl.protocol === 'https:',
    sessionSecret,
    tokenKey,
    meta,
    demoTtlHours: Number(env.DEMO_TTL_HOURS ?? 24),
    trustProxy: env.TRUST_PROXY === '1',
    enableRisingSearches: env.ENABLE_RISING_SEARCHES !== '0',
  };
}
