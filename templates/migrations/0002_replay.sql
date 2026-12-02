-- Session replay, the recorder (R3). Additive: two new tables, no change to existing ones.
--
-- replay_sessions: one row per recorded visit: who, which site and build, the screen size, why it was sent (an error
-- flushed the ring, or a full recording), how many chunks and bytes. The steps themselves are in R2
-- (app-traces, replay/<day>/<session>/…), never in D1. Kept 30 days (retention.ts; the bucket's lifecycle too).
-- replay_watch: users an admin follows for a support case: every visit of theirs is recorded in full until `until`.
CREATE TABLE IF NOT EXISTS replay_sessions (
  session TEXT PRIMARY KEY,
  user_id TEXT,
  site TEXT NOT NULL,
  build TEXT,
  viewport TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('error', 'full', 'end')),
  day TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  chunks INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  responses INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS replay_sessions_user ON replay_sessions (user_id, last_at DESC);
CREATE INDEX IF NOT EXISTS replay_sessions_last ON replay_sessions (last_at);

CREATE TABLE IF NOT EXISTS replay_watch (
  user_id TEXT PRIMARY KEY,
  until_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  by_email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS replay_watch_until ON replay_watch (until_at);
