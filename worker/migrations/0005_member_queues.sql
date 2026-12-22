-- The queues a member may ask for work in and report work to, comma-joined and sorted, or NULL for
-- every queue (PLAN §7). An invitation passes its limit on to whoever accepts it.
ALTER TABLE memberships ADD COLUMN queues TEXT;
ALTER TABLE invitations ADD COLUMN queues TEXT;
