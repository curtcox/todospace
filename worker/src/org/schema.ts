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
  `
  -- Finding tasks (PLAN §5.1; worker/src/org/texts.ts, search.ts). One row in task_texts for a
  -- task's title and body, and one for each attempt's notes. The full-text index has the same
  -- rowids, and holds no copy of the text.
  CREATE TABLE task_texts (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL);
  CREATE VIRTUAL TABLE task_search USING fts5(title, body, notes, content='', tokenize='unicode61 remove_diacritics 2');
  -- A word in the title counts for more.
  INSERT INTO task_search (task_search, rank) VALUES ('rank', 'bm25(5.0, 1.0, 1.0)');
  CREATE TABLE task_tags (tag TEXT NOT NULL, task_id TEXT NOT NULL, PRIMARY KEY (tag, task_id)) WITHOUT ROWID;
  ALTER TABLE tasks ADD COLUMN due INTEGER;   -- the deadline, or the window's end; null without either
  ALTER TABLE tasks ADD COLUMN title_key TEXT; -- the title's words, to notice repeats; null on tasks from before this

  INSERT INTO task_texts (task_id) SELECT id FROM tasks ORDER BY id;
  INSERT INTO task_search (rowid, title, body, notes) SELECT x.id, t.title, t.body, '' FROM task_texts x JOIN tasks t ON t.id = x.task_id;
  INSERT INTO task_texts (id, task_id) SELECT (SELECT COUNT(*) FROM tasks) + a.rowid, a.task_id FROM attempts a WHERE a.notes IS NOT NULL;
  INSERT INTO task_search (rowid, title, body, notes) SELECT (SELECT COUNT(*) FROM tasks) + a.rowid, '', '', a.notes FROM attempts a WHERE a.notes IS NOT NULL;
  INSERT OR IGNORE INTO task_tags (tag, task_id) SELECT j.value, t.id FROM tasks t, json_each(t.tags_json) j;
  UPDATE tasks SET due = CAST(ROUND((julianday(COALESCE(json_extract(value_curve_json, '$.due'), json_extract(value_curve_json, '$.until'))) - 2440587.5) * 86400000) AS INTEGER);

  CREATE INDEX tasks_due ON tasks (due, id) WHERE due IS NOT NULL;
  CREATE INDEX tasks_reporter ON tasks (reported_by, id);
  CREATE INDEX tasks_title ON tasks (title_key, id) WHERE state IN ('reported', 'open', 'leased', 'decomposed');
  `,
  `
  -- Each worker (worker/src/org/workers.ts): what it said when it last asked for work, and how
  -- many of its attempts at tasks with each capability signature ended how.
  CREATE TABLE workers (worker TEXT PRIMARY KEY, asked_at INTEGER NOT NULL, status_json TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE worker_attempts (worker TEXT NOT NULL, needs TEXT NOT NULL, outcome TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (worker, needs, outcome)) WITHOUT ROWID;
  INSERT INTO workers (worker, asked_at, status_json) SELECT worker, MAX(started_at), '{}' FROM attempts GROUP BY worker;
  INSERT INTO worker_attempts (worker, needs, outcome, n)
    SELECT a.worker, t.needs, a.outcome, COUNT(*) FROM attempts a JOIN tasks t ON t.id = a.task_id WHERE a.outcome IS NOT NULL GROUP BY 1, 2, 3;
  `,
  `
  -- A task's reference outside todospace (PLAN §8.9): both set or neither, and one task for each.
  ALTER TABLE tasks ADD COLUMN external_source TEXT;
  ALTER TABLE tasks ADD COLUMN external_id TEXT;
  CREATE UNIQUE INDEX tasks_external ON tasks (external_source, external_id) WHERE external_source IS NOT NULL;
  `,
  `
  -- The order of ready tasks, by queue first: an ask for some queues reads nothing of the others.
  DROP INDEX tasks_order;
  CREATE INDEX tasks_order ON tasks (queue, needs, score_key DESC, created_at, id) WHERE state = 'open' AND unmet = 0;
  `,
  `
  -- A task's texts and tags, to replace them when it is edited.
  CREATE INDEX task_texts_task ON task_texts (task_id, id);
  CREATE INDEX task_tags_task ON task_tags (task_id);
  `,
  `
  -- Notes on tasks (worker/src/org/notes.ts), and how many each has. An attempt's own notes stay with it.
  CREATE TABLE notes (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, at INTEGER NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, evidence_json TEXT);
  CREATE INDEX notes_task ON notes (task_id, id);
  ALTER TABLE tasks ADD COLUMN notes INTEGER NOT NULL DEFAULT 0;
  -- list_attempts pages through a task's by number. The index it replaces had the same rows, in no useful order.
  CREATE INDEX attempts_task_number ON attempts (task_id, number);
  DROP INDEX attempts_task;
  `,
  `
  -- What tasks wait for outside the organization (worker/src/org/outside.ts): edges name it by id, as they do a task.
  CREATE TABLE externals (id TEXT PRIMARY KEY, source TEXT NOT NULL, external_id TEXT NOT NULL, happened_at INTEGER, UNIQUE (source, external_id)) WITHOUT ROWID;
  `,
  `
  -- While paused_at is set, no new work is given out (worker/src/org/pause.ts).
  ALTER TABLE organization ADD COLUMN paused_at INTEGER;
  ALTER TABLE organization ADD COLUMN paused_by TEXT;
  ALTER TABLE organization ADD COLUMN paused_reason TEXT;
  `,
  `
  -- The queues declared, if any (worker/src/org/queues.ts). A task's queue need not be one of them.
  CREATE TABLE queues (name TEXT PRIMARY KEY, description TEXT, declared_by TEXT NOT NULL, declared_at INTEGER NOT NULL) WITHOUT ROWID;
  `,
  `
  -- The capabilities declared, if any (worker/src/org/vocabulary.ts): their other names, and what they imply, as signatures.
  CREATE TABLE capabilities (name TEXT PRIMARY KEY, also_called TEXT NOT NULL, implies TEXT NOT NULL, declared_by TEXT NOT NULL, declared_at INTEGER NOT NULL) WITHOUT ROWID;
  `,
  `
  -- Who asked for work lately, and so could take a task (worker/src/org/fit.ts).
  CREATE INDEX workers_asked ON workers (asked_at);
  `,
  `
  -- The rule by which the system added a task (worker/src/org/rules.ts), which is then about the one in related_to.
  ALTER TABLE tasks ADD COLUMN origin TEXT;
  CREATE INDEX tasks_about ON tasks (related_to, origin) WHERE origin IS NOT NULL;
  CREATE INDEX tasks_added ON tasks (created_at) WHERE origin IS NOT NULL;
  `,
  `
  -- Watching for what is wrong (worker/src/org/alerts.ts): when to look next, null with nothing to
  -- look for, and how many tasks were to be done each time.
  ALTER TABLE organization ADD COLUMN watch_at INTEGER;
  CREATE TABLE open_counts (at INTEGER PRIMARY KEY, n INTEGER NOT NULL);
  ALTER TABLE alerts ADD COLUMN muted_until INTEGER;
  CREATE INDEX alerts_state ON alerts (state, id);
  CREATE INDEX alerts_live ON alerts (id) WHERE state <> 'resolved';
  `,
  `
  -- Tasks that repeat (worker/src/org/repeat.ts): how often, and the one that came after. starts is
  -- the start a task was given; not_before also moves when it is to be tried again.
  ALTER TABLE tasks ADD COLUMN every TEXT;
  ALTER TABLE tasks ADD COLUMN starts INTEGER;
  ALTER TABLE tasks ADD COLUMN next TEXT;
  CREATE INDEX tasks_repeat ON tasks (id) WHERE every IS NOT NULL AND next IS NULL AND state = 'done';
  `,
  `
  -- Whether finishing a task in a queue needs someone's approval (worker/src/org/queues.ts).
  ALTER TABLE queues ADD COLUMN needs_approval INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- Work coming in and going out (worker/src/org/flow.ts): the events that start and end a task's
  -- time unfinished, and attempts by when they ended.
  CREATE INDEX events_flow ON events (at, type, subject) WHERE type IN ('task.reported', 'task.reopened', 'task.done', 'task.cancelled');
  CREATE INDEX attempts_ended ON attempts (ended_at);
  `,
  `
  -- Money (worker/src/org/money/funds.ts), in micro-dollars. Funds drawn from the payer: one row is open, for charges.
  CREATE TABLE funds (
    id TEXT PRIMARY KEY,            -- the reservation's, in the payer's ledger
    payer TEXT NOT NULL,
    held INTEGER NOT NULL,
    spent INTEGER NOT NULL,
    open INTEGER NOT NULL,
    close_at INTEGER NOT NULL       -- when to settle it
  );
  -- What each member spent, by calendar month (UTC).
  CREATE TABLE spending (
    month TEXT NOT NULL,
    member TEXT NOT NULL,
    sku TEXT NOT NULL,
    units INTEGER NOT NULL,
    microdollars INTEGER NOT NULL,
    PRIMARY KEY (month, member, sku)
  );
  -- The most a member may spend in a month; the organization's own is under ''.
  CREATE TABLE budgets (
    whose TEXT PRIMARY KEY,
    monthly INTEGER NOT NULL
  );
  `,
  `
  -- What was spent, kept in its key: one row written for a charge, not two, since every call pays for them.
  ALTER TABLE spending RENAME TO spending_before;
  CREATE TABLE spending (
    month TEXT NOT NULL,
    member TEXT NOT NULL,
    sku TEXT NOT NULL,
    units INTEGER NOT NULL,
    microdollars INTEGER NOT NULL,
    PRIMARY KEY (month, member, sku)
  ) WITHOUT ROWID;
  INSERT INTO spending SELECT month, member, sku, units, microdollars FROM spending_before;
  DROP TABLE spending_before;
  -- What the organization owes for what nobody called for: what its alarm did, and what it keeps. Whole units are charged when funds are next drawn.
  CREATE TABLE owed (sku TEXT PRIMARY KEY, units REAL NOT NULL) WITHOUT ROWID;
  -- From when what it keeps is yet to be charged; null while nobody pays.
  ALTER TABLE organization ADD COLUMN rent_from INTEGER;
  `,
  `
  -- When to ask the directory whether this organization is deleted, and then erase it (worker/src/org/erase.ts).
  ALTER TABLE organization ADD COLUMN erase_at INTEGER;
  `,
  `
  -- For the detectors (worker/src/org/facts.ts): what a task's text does to steer its reader, null on
  -- those from before this; unfinished tasks by deadline; and credentials that did something here and were revoked.
  ALTER TABLE tasks ADD COLUMN steering TEXT;
  CREATE INDEX tasks_steering ON tasks (state, id) WHERE steering IS NOT NULL;
  CREATE INDEX tasks_state_due ON tasks (state, due) WHERE due IS NOT NULL;
  CREATE TABLE ended_credentials (credential TEXT PRIMARY KEY, worker TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
  `,
  `
  -- 1 when the work was done before anyone was given the task (finish_task): its times say nothing of how long work takes.
  ALTER TABLE attempts ADD COLUMN elsewhere INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- What system_run found, by when (worker/src/org/digest.ts), as it was then.
  CREATE TABLE digests (at INTEGER PRIMARY KEY, digest_json TEXT NOT NULL);
  `,
  `
  -- Where alerts are sent, at most one row, and the messages about them that are not over (worker/src/org/telling.ts).
  CREATE TABLE alert_topic (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    topic TEXT NOT NULL,
    token_sealed TEXT NOT NULL,     -- encrypted: worker/src/sealed.ts
    ids_only INTEGER NOT NULL,
    set_by TEXT NOT NULL,
    set_at INTEGER NOT NULL,
    problem TEXT,                   -- why the last message could not be sent or asked about
    problem_at INTEGER
  );
  CREATE TABLE alert_messages (
    key TEXT PRIMARY KEY,           -- its Idempotency-Key at SubEtha; later ones about an alert sort after
    alert TEXT NOT NULL,
    message_json TEXT NOT NULL,     -- as first written, since a retry must be the same
    made_at INTEGER NOT NULL,
    sent_id TEXT,                   -- its id at SubEtha, once sent
    sent_at INTEGER,
    failures INTEGER NOT NULL DEFAULT 0,
    act_at INTEGER NOT NULL         -- when to send it, or ask or tell of it, next
  ) WITHOUT ROWID;
  CREATE INDEX alert_messages_alert ON alert_messages (alert, key);
  CREATE INDEX alert_messages_act ON alert_messages (act_at);
  `,
  `
  -- Where idle workers are woken from, at most one row, and those who sleep (worker/src/org/waking.ts).
  CREATE TABLE wake_topic (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    topic TEXT NOT NULL,
    token_sealed TEXT NOT NULL,     -- encrypted: worker/src/sealed.ts
    set_by TEXT NOT NULL,
    set_at INTEGER NOT NULL,
    problem TEXT,                   -- why the last message could not be sent
    problem_at INTEGER,
    ready INTEGER NOT NULL DEFAULT 0, -- the latest event that may have made work ready
    act_at INTEGER,                 -- when to look for sleepers to wake; null when there is no need
    failures INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sleepers (
    worker TEXT NOT NULL,
    tag TEXT NOT NULL,              -- what a message to it has
    status_json TEXT NOT NULL,      -- what it asked with
    queues_json TEXT NOT NULL,
    seen INTEGER NOT NULL,          -- the latest event when it was told there was nothing
    slept_at INTEGER NOT NULL,
    PRIMARY KEY (worker, tag)
  ) WITHOUT ROWID;
  CREATE INDEX sleepers_seen ON sleepers (seen);
  `,
  `
  -- 1 when the payer is no member, and pays for their own calls only (worker/src/org/money/funds.ts): one row is open for each of them, beside the organization's own.
  ALTER TABLE funds ADD COLUMN outsider INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- For a task whose reporter was no member (PLAN §2.5): who they are, without the agent.
  ALTER TABLE tasks ADD COLUMN outsider TEXT;
  CREATE INDEX tasks_outsider ON tasks (created_at, outsider) WHERE outsider IS NOT NULL;
  -- Those who may not report, by the same id.
  CREATE TABLE blocked_reporters (
    reporter TEXT PRIMARY KEY,
    reason TEXT,
    blocked_by TEXT NOT NULL,
    blocked_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  `,
  `
  -- 1 when people who are no members may report work here, for an owner to accept.
  ALTER TABLE queues ADD COLUMN outsiders INTEGER NOT NULL DEFAULT 0;
  -- What each of them reported, the newest last.
  CREATE INDEX tasks_of_outsider ON tasks (outsider, id) WHERE outsider IS NOT NULL;
  `,
  `
  -- The page anyone may read (worker/src/org/public.ts): whether there is to be one, when to make it next, and when it last was made.
  ALTER TABLE organization ADD COLUMN page_on INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE organization ADD COLUMN page_at INTEGER;
  ALTER TABLE organization ADD COLUMN page_made INTEGER;
  `,
  `
  -- What a task asks whoever does it, null for nothing, and what came of an attempt that others need (worker/src/org/results.ts).
  ALTER TABLE tasks ADD COLUMN asks_json TEXT;
  ALTER TABLE attempts ADD COLUMN result_json TEXT;
  -- The ready tasks that ask something, the best first.
  CREATE INDEX tasks_asking ON tasks (score_key DESC, created_at, id) WHERE state = 'open' AND unmet = 0 AND asks_json IS NOT NULL;
  -- 1 when only a person may offer it, and no agent of theirs.
  ALTER TABLE capabilities ADD COLUMN people_only INTEGER NOT NULL DEFAULT 0;
  -- Whose key texts are published at HashBin with, at most one row (worker/src/org/content.ts).
  CREATE TABLE content_store (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    key_sealed TEXT NOT NULL,       -- encrypted: worker/src/sealed.ts
    keep_months INTEGER NOT NULL,
    set_by TEXT NOT NULL,
    set_at INTEGER NOT NULL
  );
  `,
  // The only members who have a capability, by their accounts' ids; null for any.
  `ALTER TABLE capabilities ADD COLUMN only_members_json TEXT;`,
  `
  -- Something outside that is a task of another organization here (worker/src/org/outside.ts): the member
  -- by whose leave the system looks there, when to look next, and whether it was found cancelled.
  ALTER TABLE externals ADD COLUMN reader TEXT;
  ALTER TABLE externals ADD COLUMN look_at INTEGER;
  ALTER TABLE externals ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;
  -- When it was first named; null for one from before this was kept.
  ALTER TABLE externals ADD COLUMN since INTEGER;
  CREATE INDEX externals_look ON externals (look_at) WHERE look_at IS NOT NULL;
  CREATE INDEX externals_waited ON externals (id) WHERE happened_at IS NULL;
  `,
  `
  -- The ready tasks that are decisions (worker/src/org/facts.ts): they ask something, or need decide, as Tasklines says it.
  CREATE INDEX tasks_deciding ON tasks (id) WHERE state = 'open' AND unmet = 0 AND (asks_json IS NOT NULL OR instr(',' || needs || ',', ',decide,') > 0);
  `,
  `
  -- Audit snapshots (worker/src/org/audit.ts): whether to publish them, those published, and how far the events are hashed.
  ALTER TABLE content_store ADD COLUMN snapshots INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE snapshots (
    seq INTEGER PRIMARY KEY,        -- the last event it is of
    cid TEXT NOT NULL,
    at INTEGER NOT NULL,
    kept_until INTEGER NOT NULL
  );
  CREATE TABLE hashed (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    seq INTEGER NOT NULL,           -- the last event hashed
    hash TEXT NOT NULL,
    due_at INTEGER,                 -- when to publish the next, null for not until the daily run
    failures INTEGER NOT NULL DEFAULT 0,
    problem TEXT                    -- why it failed last
  );
  `,
];

/** The tables the migrations create, read from their SQL. */
export const ORG_TABLES: readonly string[] = [...new Set(ORG_MIGRATIONS.flatMap((m) => [...m.matchAll(/CREATE (?:VIRTUAL )?TABLE (\w+)/g)].map((x) => x[1] ?? "")))];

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
