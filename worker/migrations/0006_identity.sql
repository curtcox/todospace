-- Signing in with devicebasedauth.org (PLAN §7).

-- Browser sessions. Only a hash of each cookie is kept.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,    -- SHA-256 of the token, hex
  account TEXT NOT NULL,          -- the DBA account signed in
  display_name TEXT NOT NULL,
  credential_id TEXT,             -- the device credential it was signed in with, if any: revoking that ends the session
  created_at INTEGER NOT NULL,    -- ms since the epoch
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_credential ON sessions (credential_id);

-- Credentials that have called and not expired, so a revocation finds the worker whose leases to take back.
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,            -- DBA's credential id (crd_…)
  principal TEXT NOT NULL,        -- who it calls as
  member TEXT NOT NULL,           -- who organizations know it as: its account
  expires_at INTEGER NOT NULL
);
CREATE INDEX credentials_principal ON credentials (principal);

-- Revocations DBA has told us of, before its status list (cached up to a minute) says so.
CREATE TABLE revocations (
  status TEXT PRIMARY KEY,        -- the credential's place in the issuer's status list
  credential_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL     -- when the credential would have expired, after which this is not needed
);

-- Local mode only: the stand-in issuer's key and the credentials it issued (worker/src/providers/dba-local.ts).
CREATE TABLE dev_issuer (
  id INTEGER PRIMARY KEY,         -- always 1
  key_json TEXT NOT NULL
);
CREATE TABLE dev_credentials (
  idx INTEGER PRIMARY KEY AUTOINCREMENT,
  cid TEXT NOT NULL UNIQUE,
  exp INTEGER NOT NULL,           -- seconds since the epoch, as in the credential
  revoked INTEGER NOT NULL DEFAULT 0
);
