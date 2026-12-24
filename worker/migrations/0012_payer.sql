-- Who pays for an organization (PLAN §10): one of its owners, or nobody. Until now nothing cost
-- anything; whoever made an organization, and is still an owner, pays from here on.
ALTER TABLE organizations ADD COLUMN payer TEXT;
UPDATE organizations SET payer = created_by WHERE EXISTS (
  SELECT 1 FROM memberships m WHERE m.organization = organizations.id AND m.principal = organizations.created_by AND (',' || m.roles || ',') LIKE '%,owner,%'
);
