-- No recorder for a scheduler any more: an owner's daily job is their own (docs/cronly.md). Only local
-- mode writes here, so what was recorded is let go.
DROP TABLE dev_recordings;
CREATE TABLE dev_recordings (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL CHECK (provider IN ('ledger', 'messaging', 'content')),
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
