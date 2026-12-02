-- Errors from every surface, grouped (R1). Additive: two new tables, no change to existing ones.
--
-- error_groups: one row per fingerprint (a normalised message + where it broke), `c:` from a browser, `a:` from the
-- API. status is the declared machine "error group" (packages/shared/src/machines.ts; triggers in 0182).
-- error_hits: who and where each occurrence was, at most a few per group and session, kept 30 days (the cron prunes),
-- so a group links to the sessions that hit it. Never the typed text, an address or the agent string.
CREATE TABLE IF NOT EXISTS error_groups (
  fingerprint TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('client', 'api')),
  message TEXT NOT NULL,
  where_at TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',
  status_at INTEGER,
  status_by TEXT,
  note TEXT,
  last_stack TEXT,
  last_build TEXT,
  reopened INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS error_groups_status_last ON error_groups (status, last_at DESC);
CREATE INDEX IF NOT EXISTS error_groups_last ON error_groups (last_at DESC);

CREATE TABLE IF NOT EXISTS error_hits (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  at INTEGER NOT NULL,
  user_id TEXT,
  anon TEXT,
  session TEXT,
  request TEXT,
  channel TEXT,
  build TEXT,
  device TEXT,
  path TEXT,
  status INTEGER,
  ms INTEGER
);
CREATE INDEX IF NOT EXISTS error_hits_group_at ON error_hits (fingerprint, at DESC);
CREATE INDEX IF NOT EXISTS error_hits_group_session ON error_hits (fingerprint, session);
CREATE INDEX IF NOT EXISTS error_hits_at ON error_hits (at);
CREATE INDEX IF NOT EXISTS error_hits_user ON error_hits (user_id, at DESC);
