-- What anyone may read of a public organization (PLAN §2.5), as its object last made it. Read only together
-- with the organization's row, which says whether it is public still.
CREATE TABLE public_pages (
  organization TEXT PRIMARY KEY,
  made_at INTEGER NOT NULL,
  page_json TEXT NOT NULL
);
