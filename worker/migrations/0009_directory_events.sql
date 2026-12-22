-- What was done to organizations, members and invitations, by whom and from which credential
-- (PLAN §11). Append-only: the other tables keep only how things stand. Types are
-- DIRECTORY_EVENT_TYPES in @todospace/spec.
CREATE TABLE directory_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  organization TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  credential TEXT NOT NULL,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX directory_events_organization ON directory_events (organization, seq);
