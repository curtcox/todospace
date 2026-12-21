-- The global directory (PLAN §6.1). Organizations' own data lives in their Durable Objects;
-- D1 holds what spans organizations. Migrations only add tables and columns (AGENTS.md).

-- Replies to writes that carried an Idempotency-Key, per principal (PLAN §3, rule 3). Reusing a
-- key with a different request is refused, so a retry can never be mistaken for a new request.
CREATE TABLE idempotency (
  principal TEXT NOT NULL,
  key TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_hash TEXT NOT NULL,     -- SHA-256 of the operation name and canonical input
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,    -- ms since the epoch
  PRIMARY KEY (principal, key)
);
CREATE INDEX idempotency_created ON idempotency (created_at);
