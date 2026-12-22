-- Counting the organizations an account has made, against its quota (worker/src/limits.ts).
CREATE INDEX organizations_created_by ON organizations (created_by);
