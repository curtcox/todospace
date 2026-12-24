-- When an organization was deleted, and by whom (PLAN §11). Its rows stay for some days, so that an
-- owner can bring it back, and then its Durable Object erases them (worker/src/org/erase.ts).
ALTER TABLE organizations ADD COLUMN deleted_at INTEGER;
ALTER TABLE organizations ADD COLUMN deleted_by TEXT;
