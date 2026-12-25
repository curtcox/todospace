-- Who may see an organization (PLAN §2.5): its members, or anyone signed in.
ALTER TABLE organizations ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public'));
