-- The directory (PLAN §6.1, §7): organizations, who belongs to each with which roles, and the
-- invitations that let someone join. An organization's own data lives in its Durable Object.

CREATE TABLE organizations (
  id TEXT PRIMARY KEY,            -- org_<ULID>
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,       -- the principal who made it, its first owner
  created_at INTEGER NOT NULL     -- ms since the epoch
);

-- Roles are a comma-joined subset of ROLES in @todospace/spec, sorted.
CREATE TABLE memberships (
  organization TEXT NOT NULL,
  principal TEXT NOT NULL,
  roles TEXT NOT NULL,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'agent', 'workload')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (organization, principal)
);
CREATE INDEX memberships_principal ON memberships (principal, organization);

-- Only a hash of each code is kept: the code itself is shown once, to the owner who made it.
CREATE TABLE invitations (
  code_hash TEXT PRIMARY KEY,     -- SHA-256 of the code, hex
  organization TEXT NOT NULL,
  roles TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_by TEXT,
  accepted_at INTEGER
);
CREATE INDEX invitations_organization ON invitations (organization);
