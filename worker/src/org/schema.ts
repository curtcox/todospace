// The organization's own tables, in its Durable Object's SQLite (PLAN §2.1, §6.1). Each entry is
// one migration, applied once in order when the object starts. Migrations only add tables and
// columns (AGENTS.md): to change one, add another. The CHECK lists repeat closed sets from
// @todospace/spec (tasks.ts); worker/test/closed-sets.test.ts keeps them equal.
// Times are ms since the epoch; JSON columns end in _json.

export const ORG_MIGRATIONS: readonly string[] = [
  `
  -- This organization: one row.
  CREATE TABLE organization (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    queue TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL CHECK (state IN ('reported', 'open', 'leased', 'done', 'decomposed', 'failed', 'cancelled')),
    needs TEXT NOT NULL DEFAULT '',           -- capability signature: sorted, lower case, comma-joined
    importance INTEGER NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
    value_curve_json TEXT NOT NULL DEFAULT '{"kind":"standard"}',
    not_before INTEGER,                       -- not ready before this time (the "later" view)
    est_p50_h REAL,
    est_p90_h REAL,
    parent TEXT,                              -- set on parts of a decomposed task
    related_to TEXT,                          -- e.g. the task a reporter was working on
    tags_json TEXT NOT NULL DEFAULT '[]',
    reported_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    unmet INTEGER NOT NULL DEFAULT 0,         -- dependencies not yet satisfied (PLAN §5.2)
    open_parts INTEGER NOT NULL DEFAULT 0,    -- for a decomposed task, parts not yet finished
    attempts INTEGER NOT NULL DEFAULT 0,      -- leases issued so far
    fence INTEGER NOT NULL DEFAULT 0,         -- the last lease's fence: monotonic per task (PLAN §5.6)
    version INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX tasks_state ON tasks (state);
  CREATE INDEX tasks_parent ON tasks (parent);
  CREATE INDEX tasks_ready ON tasks (needs, queue) WHERE state = 'open' AND unmet = 0;

  -- task_id waits for after_id (Tasklines: task_id has after:after_id).
  CREATE TABLE edges (
    task_id TEXT NOT NULL,
    after_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'after' CHECK (kind IN ('after')),
    PRIMARY KEY (task_id, after_id)
  );
  CREATE INDEX edges_after ON edges (after_id);

  -- Live leases only: at most one per task. How each one ended is its attempt.
  CREATE TABLE leases (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL UNIQUE,
    worker TEXT NOT NULL,
    fence INTEGER NOT NULL,
    issued_at INTEGER NOT NULL,
    heartbeat_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX leases_worker ON leases (worker);
  CREATE INDEX leases_expires ON leases (expires_at);

  -- One per lease, kept after the lease ends: the history behind estimates and forecasts.
  CREATE TABLE attempts (
    lease_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    worker TEXT NOT NULL,
    number INTEGER NOT NULL,
    fence INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    outcome TEXT CHECK (outcome IN ('done', 'decomposed', 'failed', 'released', 'expired', 'revoked')),
    effort_h REAL,
    notes TEXT,
    evidence_json TEXT,
    failure_json TEXT,
    late_report_json TEXT                     -- a report that arrived after the lease ended, kept for review
  );
  CREATE INDEX attempts_task ON attempts (task_id);
  CREATE INDEX attempts_worker ON attempts (worker);

  -- Append-only. Types are EVENT_TYPES in @todospace/spec.
  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    type TEXT NOT NULL,
    subject TEXT,
    data_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX events_subject ON events (subject, seq);

  CREATE TABLE alerts (
    id TEXT PRIMARY KEY,
    detector TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    subject TEXT,
    dedup_key TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('open', 'acked', 'resolved', 'muted')),
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    explanation TEXT NOT NULL DEFAULT ''
  );

  -- Every version is kept; the highest is in force.
  CREATE TABLE policies (
    kind TEXT NOT NULL CHECK (kind IN ('scoring', 'rule', 'detector', 'wip', 'lease')),
    version INTEGER NOT NULL,
    body_json TEXT NOT NULL,
    set_by TEXT NOT NULL,
    set_at INTEGER NOT NULL,
    PRIMARY KEY (kind, version)
  );
  `,
  `
  -- A part waits for its ancestors' prerequisites too (PLAN §5.2). They are copied onto the part
  -- as edges marked with the ancestor they came from, so finishing a task updates every waiter alike.
  ALTER TABLE edges ADD COLUMN via TEXT;
  `,
  `
  -- list_tasks pages newest first (by id) within a state or a queue (PLAN §5.1; the query plans
  -- are checked in worker/test/org/query-plans.test.ts). An index holds no data of its own, so
  -- the one on state alone, which the new one covers, goes.
  CREATE INDEX tasks_state_id ON tasks (state, id);
  CREATE INDEX tasks_queue_id ON tasks (queue, id);
  DROP INDEX tasks_state;
  `,
  `
  -- Replies to writes that carried an Idempotency-Key, kept for a day (worker/src/org/replies.ts).
  CREATE TABLE replies (
    principal TEXT NOT NULL,
    key TEXT NOT NULL,
    operation TEXT NOT NULL,
    request_hash TEXT NOT NULL,               -- SHA-256 of the operation name and canonical input
    reply_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (principal, key)
  );
  CREATE INDEX replies_created ON replies (created_at);
  `,
  `
  -- The credential each event's call was made with (PLAN §11); null for the system, and before this.
  ALTER TABLE events ADD COLUMN credential TEXT;
  `,
  `
  -- The order of ready tasks (worker/src/org/order.ts). rescore_at says when score_key must be
  -- worked out: at once for a new task, and for every task there was. The index it replaces had
  -- the same rows, in no useful order.
  ALTER TABLE tasks ADD COLUMN score_key REAL NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN rescore_at INTEGER DEFAULT 0;
  CREATE INDEX tasks_order ON tasks (needs, score_key DESC, created_at, id) WHERE state = 'open' AND unmet = 0;
  CREATE INDEX tasks_rescore ON tasks (rescore_at) WHERE state = 'open' AND unmet = 0;
  DROP INDEX tasks_ready;
  `,
];

/** The tables the migrations create, read from their SQL. */
export const ORG_TABLES: readonly string[] = ORG_MIGRATIONS.flatMap((m) => [...m.matchAll(/CREATE TABLE (\w+)/g)].map((x) => x[1] ?? ""));

/** Apply the migrations this object has not run yet, each in its own transaction. */
export function migrate(storage: DurableObjectStorage): void {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const applied = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations").one().n;
  ORG_MIGRATIONS.slice(applied).forEach((m, i) => {
    storage.transactionSync(() => {
      sql.exec(m);
      sql.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", applied + i + 1, Date.now());
    });
  });
}
