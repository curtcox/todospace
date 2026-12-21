-- Invitations get an id (ivt_<ULID>) that owners list and revoke them by, apart from the secret
-- code, of which only the hash is kept. A revoked invitation expires at once; the row stays.
ALTER TABLE invitations ADD COLUMN id TEXT;
-- Rows made before ids: a stand-in id from the code's hash, which reveals nothing of the code.
UPDATE invitations SET id = 'ivt_' || upper(substr(code_hash, 1, 26)) WHERE id IS NULL;
CREATE UNIQUE INDEX invitations_id ON invitations (id);
