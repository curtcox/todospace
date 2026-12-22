-- Whether someone is still signed in, asked when one of their credentials is revoked (PLAN §7).
CREATE INDEX sessions_account ON sessions (account);
