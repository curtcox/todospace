-- Local mode only (worker/src/providers/dba-local.ts): what the stand-in issuer decides at each use.
-- Uses of a credential whose grant limits them, and the uses that wait for someone to approve them.
ALTER TABLE dev_credentials ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
CREATE TABLE dev_approvals (
  id TEXT PRIMARY KEY,
  use_key TEXT NOT NULL UNIQUE,   -- the credential, action, resource and request it is for
  about TEXT NOT NULL,            -- what the page says is asked
  answer TEXT                     -- allow or deny; null while it waits
);
