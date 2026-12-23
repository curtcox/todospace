-- The capabilities a member may offer when they ask for work, as a signature: lowercase, sorted and
-- comma-joined; empty for none, or NULL for any (PLAN §5.5). An invitation passes its limit on to
-- whoever accepts it.
ALTER TABLE memberships ADD COLUMN capabilities TEXT;
ALTER TABLE invitations ADD COLUMN capabilities TEXT;
