-- Local mode only (PLAN §6.3): what the local provider stand-ins would have sent, and a pretend
-- ledger. Production never writes these tables; local providers are refused there.

CREATE TABLE dev_recordings (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL CHECK (provider IN ('ledger', 'messaging', 'scheduler', 'content')),
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- A payer with a row here has that many micro-dollars left; payers without one are unlimited.
CREATE TABLE dev_ledger (
  payer TEXT PRIMARY KEY,
  balance INTEGER NOT NULL
);

CREATE TABLE dev_reservations (
  id TEXT PRIMARY KEY,
  payer TEXT NOT NULL,
  sku TEXT NOT NULL,
  microdollars INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('held', 'committed', 'released'))
);
