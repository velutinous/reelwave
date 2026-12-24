-- Reelwave schema v1. All timestamps are epoch milliseconds (UTC). Every user-owned row cascades on user delete.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('demo', 'live')),
  display_name TEXT NOT NULL,
  niche TEXT NOT NULL DEFAULT 'outdoor',
  region TEXT NOT NULL DEFAULT 'GB',
  language TEXT NOT NULL DEFAULT 'en',
  time_zone TEXT NOT NULL DEFAULT 'Europe/London',
  alert_min_multiple REAL NOT NULL DEFAULT 2.0,
  daily_alert_cap INTEGER NOT NULL DEFAULT 3,
  quiet_start INTEGER NOT NULL DEFAULT 22,
  quiet_end INTEGER NOT NULL DEFAULT 7,
  film_minutes INTEGER NOT NULL DEFAULT 20,
  style TEXT NOT NULL DEFAULT 'playful',
  audience TEXT NOT NULL DEFAULT 'hikers and trail runners',
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE watch_terms (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  term TEXT NOT NULL CHECK (length(term) BETWEEN 2 AND 60),
  kind TEXT NOT NULL CHECK (kind IN ('include', 'exclude')),
  UNIQUE (user_id, term, kind)
);

CREATE TABLE trends (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('format', 'hook', 'topic', 'transition', 'challenge', 'audio', 'niche')),
  evidence TEXT NOT NULL CHECK (evidence IN ('on_page', 'rising_searches', 'reels_trends')),
  niche TEXT NOT NULL,
  source_label TEXT NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, title, kind, evidence)
);

CREATE TABLE trend_observations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trend_id TEXT NOT NULL REFERENCES trends(id) ON DELETE CASCADE,
  observed_at INTEGER NOT NULL,
  uses INTEGER NOT NULL CHECK (uses >= 0),
  source_label TEXT NOT NULL,
  UNIQUE (trend_id, observed_at)
);

-- Shared public feed cache (user_id NULL) and sandbox sample rows (user_id set, never shown to live accounts).
CREATE TABLE feed_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('google_trends_rss')),
  geo TEXT NOT NULL,
  url TEXT NOT NULL,
  etag TEXT,
  last_attempt_at INTEGER,
  last_ok_at INTEGER,
  last_error TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (kind, geo)
);

CREATE TABLE feed_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  approx_traffic_lower_bound INTEGER,
  url TEXT,
  published_at INTEGER,
  seen_at INTEGER NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX feed_items_source ON feed_items(source_id, seen_at);

CREATE TABLE reels (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permalink TEXT NOT NULL,
  format TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual', 'csv', 'sample')),
  views INTEGER,
  reach INTEGER,
  shares INTEGER,
  saves INTEGER,
  follows INTEGER,
  watch_seconds REAL,
  trend_id TEXT REFERENCES trends(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, permalink)
);

CREATE TABLE csv_imports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rows_json TEXT NOT NULL,
  errors_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'discarded')),
  created_at INTEGER NOT NULL
);

CREATE TABLE follower_snapshots (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  captured_at INTEGER NOT NULL,
  followers INTEGER NOT NULL CHECK (followers >= 0),
  PRIMARY KEY (user_id, captured_at)
);

CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trend_id TEXT NOT NULL REFERENCES trends(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('emerging', 'rising')),
  pace_previous REAL NOT NULL,
  pace_latest REAL NOT NULL,
  multiple REAL NOT NULL,
  window_hours REAL NOT NULL,
  latest_observed_at INTEGER NOT NULL,
  recheck_at INTEGER NOT NULL,
  score INTEGER NOT NULL,
  confidence TEXT NOT NULL,
  factors_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'saved', 'dismissed')),
  snoozed_until INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX alerts_user_created ON alerts(user_id, created_at);

CREATE TABLE alert_feedback (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  value TEXT NOT NULL CHECK (value IN ('useful', 'not_relevant')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, alert_id)
);

CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alert_id TEXT UNIQUE REFERENCES alerts(id) ON DELETE SET NULL,
  trend_id TEXT REFERENCES trends(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL,
  idea_json TEXT NOT NULL,
  variant INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('draft', 'scheduled', 'published', 'cancelled')),
  scheduled_for INTEGER,
  published_reel_id TEXT REFERENCES reels(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX plans_user_schedule ON plans(user_id, scheduled_for);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('alert', 'reminder', 'system')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'delivered', 'skipped', 'failed')),
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  UNIQUE (user_id, dedupe_key)
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('poll_feeds', 'detect_trends', 'send_reminder', 'expire_demos')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_at INTEGER NOT NULL,
  locked_until INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX jobs_due ON jobs(status, run_at);

CREATE TABLE ig_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ig_user_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  account_type TEXT,
  scopes TEXT NOT NULL,
  token_ciphertext BLOB,
  token_expires_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('connected', 'expired', 'revoked')),
  last_error TEXT,
  connected_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
