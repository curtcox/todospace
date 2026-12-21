# todospace: plan

A hosted task-management system for three actors:

- **Workers** (people, AI agents, scripts and CI jobs) ask for work, report work done or broken
  down, and report work that needs doing.
- **Managers** watch. They do not create or assign work. They want to know how much is left and
  when a given item will be done.
- **The system** analyses the work all the time, triggered by workers, managers and the clock. It
  keeps indexes, dependencies, ordering, leases, capabilities, WIP limits and history. It creates
  follow-up tasks, watches for trouble and alerts managers.

It runs on Cloudflare. It uses the 256t ecosystem services for identity (devicebasedauth.org, "DBA"),
money (tally), time (cronly), messaging (SubEtha) and content (HashBin and 256t), and the
Tasklines format from Todo. It provides a website, REST, MCP, WebMCP, a CLI, an SDK and agent
plugins, all generated from **one operation list**.

**Status:** plan only (2026-12-21). Nothing is built. Work is tracked in [TASKS.md](TASKS.md)
(Tasklines). The questions that most change the plan are in [§16](#16-open-questions).

**Names used here.** "Crony" in the brief is **cronly** (cronly.org). "todos" is **Todo**
(curtcox/todo) and its **Tasklines** format and `tasklines` CLI. Todo is a static app, not a hosted
service, which matters for §13. "todospace.example" stands for whatever domain an instance uses:
domains are configuration (PRINCIPLES §3.2).

---

## Contents

1. [Principles and position in the ecosystem](#1-principles-and-position-in-the-ecosystem)
2. [Domain model](#2-domain-model)
3. [Worker protocol](#3-worker-protocol)
4. [Manager views](#4-manager-views)
5. [The system: analysis engine](#5-the-system-analysis-engine)
6. [Architecture on Cloudflare](#6-architecture-on-cloudflare)
7. [Identity, membership and authorization](#7-identity-membership-and-authorization)
8. [Surfaces: website, REST, MCP, WebMCP, CLI and more](#8-surfaces)
9. [The operation list](#9-the-operation-list)
10. [Money: metering and prices](#10-money-metering-and-prices)
11. [Security and abuse](#11-security-and-abuse)
12. [Dogfooding](#12-dogfooding)
13. [Gaps in the 256t services](#13-gaps-in-the-256t-services)
14. [Repository layout and engineering conventions](#14-repository-layout-and-engineering-conventions)
15. [Phases](#15-phases)
16. [Open questions](#16-open-questions)

---

## 1. Principles and position in the ecosystem

todospace follows the 256t
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md):
MIT licence, a written spec with conformance vectors, providers behind adapters, a local mode with
no third-party accounts, self-hosting, a user export, prepaid reserve-then-settle pricing through
tally inside the 15–50% margin band, immutable `/v1/`, typed errors, and DBA as the identity layer.

**Is todospace a "shared service"?** PRINCIPLES §8.2 admits a new shared service only when it is
*generic*: "its API knows nothing about any particular app's document types". A task queue with
leases, dependencies and capabilities is arguably generic: a task is opaque text plus fields, much
as a SubEtha message is. But todospace is also an end-user product with opinions (scoring,
forecasting, auto-created tasks). The proposal is:

- The **core** (tasks, edges, leases, capabilities, events) is a generic, specced service with
  vectors. Its API knows no app's document types. Task bodies are opaque Markdown, plus typed
  attachments by CID.
- The **policies** (scoring, auto-task rules, detectors) are data that each workspace can see and
  change, not hidden behaviour.
- The **website** is a client of the public operation list, with no private routes.

If the owner prefers otherwise, the alternative is to declare a deviation in `AGENTS.md`
(PRINCIPLES §13). See [Q1](#16-open-questions).

**Design rules specific to todospace:**

1. **The system decides by rules, and delegates judgement as tasks.** The analysis engine is
   deterministic and explainable: every score, forecast and alert can say why. When judgement is
   needed ("split this", "review this", "why did this fail?"), the system **creates a task** for
   a worker, who may be an AI agent. It never quietly calls a model and acts on the answer.
   Optional AI assistance (§5.11) only *proposes*, and the proposal still goes through a task or
   a user action.
2. **The server owns time.** Leases, heartbeats, expiry, attempt counts and history live on the
   server. Tasklines stays the interchange format. Its own docs reject timed leases and automatic
   assignment, so they are not pushed into it.
3. **Every write is idempotent and fenced.** Workers retry, networks drop. A completion carries the
   lease's fencing token, so a stale worker cannot complete a task that was given to someone else.
4. **Multi-tenant from day one.** cloudmail's lesson: it has no `account_id`, and adding tenancy
   later is the expensive part. Every row and every route is scoped to a workspace.
5. **One operation list.** No surface-only routes. The UI, MCP, WebMCP, CLI and SDK all call the
   same operations, so they cannot drift.

---

## 2. Domain model

All entities live inside a **workspace**: a tenant with its own tasks, members, policies, payer
and alert topic. A workspace may have **queues**, which are named partitions such as `build`,
`docs` and `ops`. A queue groups tasks for capability defaults, WIP limits and DBA resource
scoping (`queue:<ws>/<queue>`).

### 2.1 Entities

| Entity | Key fields | Notes |
|---|---|---|
| **Workspace** | `ws_id`, name, owner `acct`, payer `acct`, policies, alert topic, created | The DBA owner account pays for it through tally (§10). |
| **Member** | `ws_id`, principal (DBA `acct`, or a device `dk` for a single agent), roles (`owner`, `manager`, `worker`), display name, kind (`human`/`agent`/`workload`) | DBA has no organizations, so todospace owns membership (§7, §13). |
| **Worker profile** | member, declared capabilities, granted capabilities, demonstrated capabilities, WIP limit, availability (now/until, weekly window plus time zone), last seen, reliability stats | Declared on each ask; granted by an owner; demonstrated from history. |
| **Task** | `task_id` (ULID), `ws_id`, queue, title, body (Markdown, opaque), state, `needs` (capabilities), importance, value curve, due, estimate (distribution), risk, origin, parent, `created_by`, `reported_by`, tags, external refs, evidence refs, `version` | §2.2–§2.4. |
| **Edge** | from, to, kind (`after` FS, plus `start-after` SS later), lag | Dependency graph. Cycles are refused on insert. |
| **Lease** | `lease_id`, task, worker, issued, expires, heartbeat, `fence` (monotonic per task), attempt number | One live lease per task (contention is impossible by construction, §6.2). |
| **Attempt** | task, worker, lease, start, end, outcome (`done`, `decomposed`, `failed`, `released`, `expired`, `revoked`), effort reported, notes, evidence | The history behind estimates, forecasts and assignment quality. |
| **Event** | seq, ws, time, actor, type, subject, data | Append-only. The source of every view, webhook and export. |
| **Alert** | id, ws, detector, severity, subject, dedup key, state (`open`, `acked`, `resolved`, `muted`), first/last seen, count, explanation | Delivered through SubEtha (§5.10). |
| **Policy** | ws, kind (`scoring`, `rule`, `detector`, `wip`, `lease`), versioned JSON | Data, not code. Every change is an event. |

### 2.2 Task states

```
             ┌──────────── reopen ─────────────┐
             ▼                                 │
 reported → open ──lease──► leased ──done────► done
             │  ▲            │  │ decomposed──► decomposed (rolls up when its parts finish)
             │  └─ expire / release / revoke ─┘  └─failed──► failed (may spawn follow-ups; may reopen)
             └──────────── cancel ────────────► cancelled
```

- `open` splits into derived views: **ready** (every dependency is satisfied), **blocked**, **later**
  (not before a start date) and **unassignable** (no current worker has the needed capabilities).
  These are computed and indexed, not stored as states.
- `decomposed` is a parent whose work moved into its parts. It finishes when they all finish
  (Tasklines' rollup), and it counts as satisfied for `after:` edges only then.
- `failed` is a terminal outcome of an **attempt**, not necessarily of the task. A policy decides
  whether the task reopens (retry with backoff, up to N attempts) or stays failed.

### 2.3 Importance and the value of time

The brief asks for ordering by "the relationship between task completion time and task
benefits". Each task carries:

- `importance`: a value on a small closed scale (1–5), or a number in workspace-defined
  **value units**.
- `value_curve`: how value changes with completion time. It comes from a closed set, so it can be
  computed and explained:
  - `standard`: constant value, with gentle aging so nothing starves;
  - `deadline`: full value until `due`, then a fixed loss (hard deadline);
  - `decay`: value falls linearly or exponentially after `start_by`, or from creation (soft
    urgency);
  - `expedite`: high cost of delay right away (incidents);
  - `window`: valuable only between two times (worthless before and after).
- From these, the scorer computes the **cost of delay** per hour at any time (§5.3).

### 2.4 Estimates

Estimates are distributions, not points: `est: {p50, p90}` in hours, or a single point that gets a
default spread. Sources, from most to least trusted:

1. measured history for similar tasks (same queue, tags and capability signature);
2. the worker's estimate on report or claim;
3. the reporter's estimate;
4. the queue default.

Each attempt records the actual effort, which recalibrates the estimates (§5.4).

---

## 3. Worker protocol

Each call below is an operation (§9), so it is the same over REST, MCP, CLI and SDK. All writes
take an `Idempotency-Key`.

### 3.1 Ask for work: `ask_for_work`

**Request**

```jsonc
{
  "workspace": "ws_…",          // optional when the worker belongs to one workspace
  "queues": ["build", "docs"],  // optional filter
  "status": {                   // all optional
    "capabilities": ["ts", "tests", "gpu"],  // offered now; at most what is granted (§5.5)
    "available_until": "2026-12-21T23:00:00Z",
    "max_tasks": 1,             // the worker's own WIP limit for this ask
    "load": 0.3,                // 0..1, a self-reported hint
    "max_effort_h": 2,          // "only give me something that fits"
    "note": "low on tokens"
  },
  "wait_s": 20                  // long-poll up to this long (REST ≤ 25 s; MCP via task, §8.3)
}
```

**Responses.** They form a closed set, typed in `spec/errors.json` and the response schema:

| Outcome | HTTP | Body |
|---|---|---|
| `task`: work to do | 200 | `{outcome:"task", lease:{id, fence, expires, heartbeat_every_s}, task:{…, why}, resumed: bool}`. `resumed: true` means a task the worker already holds (§5.7): an existing lease comes back **before** any new one. `why` explains the choice (§5.3). |
| `auth_failure` | 401 / 403 | `code` ∈ `unauthenticated`, `credential_revoked`, `not_a_member`, `forbidden_queue`, `step_up_required` (with DBA's challenge), `workload_refused` |
| `try_again_later` | 200 (`outcome`) | `{outcome:"try_again_later", retry_after_s, reason, wake}`. `reason` ∈ `no_ready_work`, `no_matching_capability`, `wip_limit_reached`, `outside_availability`, `workspace_paused`, `rate_limited`. `wake` names a SubEtha topic and filter to subscribe to instead of polling (§8.6). |
| `payment_required` | 402 | The workspace payer's allowance is exhausted. Carries tally's `topup_url`. |
| `unavailable` | 503 | Fail closed (ledger or dependency down). Carries `retry_after_s`. |

`try_again_later` is a normal answer, not an error, so agents don't treat "nothing to do" as a
failure.

### 3.2 Hold, extend, give back

- `heartbeat {lease, fence, progress?, note?}` extends the lease (§5.6). Its reply can carry
  `cancel_requested: true` if the task was cancelled or a policy took it back.
- `release {lease, fence, reason}` gives the task back without failing it.

### 3.3 Report something done: `report_done`

```jsonc
{
  "lease": "ls_…", "fence": 7,
  "outcome": "done" | "decomposed" | "failed",
  "effort_h": 1.5,
  "evidence": [{"kind":"commit","ref":"…"}, {"kind":"cid","ref":"…"}, {"kind":"url","ref":"…"}],
  "notes": "…",
  "parts": [ /* when decomposed: new tasks, as in report_needed, with edges among them */ ],
  "failure": { "class": "blocked_by_missing_info" | "environment" | "too_large" | "wrong_capability" | "bug" | "other", "detail": "…" }
}
```

- A stale `fence` gets `409 lease_lost`, and the report is kept as an orphan attempt for review.
- `decomposed` atomically creates the parts (each can inherit the parent's queue, `needs` and
  importance), adds the edges, marks the parent `decomposed` and frees the worker. The worker
  can ask to **keep** the first part (`keep_first: true`), which keeps WIP flow.
- Evidence is kept by reference: commit SHAs, PR URLs, or 256t CIDs published to HashBin (§8.8).

### 3.4 Report something that needs doing: `report_needed`

```jsonc
{
  "workspace": "ws_…",
  "tasks": [{
    "key": "a",                          // local key, for edges within this call
    "title": "…", "body": "…",
    "queue": "docs", "needs": ["docs"],
    "importance": 3, "value_curve": {"kind":"deadline","due":"2027-01-05"},
    "est": {"p50": 2, "p90": 6},
    "after": ["tsk_…", "b"],             // existing ids or local keys
    "parent": "tsk_…",
    "related_to": "tsk_…",               // e.g. found while working on it
    "tags": ["#bug"]
  }],
  "tasklines": "- [ ] …"                 // alternative: Tasklines text, parsed server side
}
```

- Duplicates are detected (§5.9) and returned as `possible_duplicate_of`, not refused.
- Workers can only report into queues their grant covers. The system applies intake rules (§5.8)
  and tells the reporter what it did (`created`, `review_task_added`, `merged_into`).

### 3.5 Helpers for workers

`get_task`, `list_my_leases`, `explain_task` (why it is or isn't ready, and its score), and
`add_note` (progress notes and links without changing state).

---

## 4. Manager views

Managers have read-only operations, which never change tasks. The only writes they make are to
their own alert acknowledgements and subscriptions.

### 4.1 Outstanding work: `get_outstanding`

- Counts and effort (p50/p90 summed by simulation, not by adding percentiles) by state, queue,
  capability, importance and age.
- Ready vs blocked vs unassignable, with the top blockers: the tasks whose completion unblocks
  the most effort.
- Trends: arrival vs completion rate (cumulative flow), WIP, cycle time and lead time
  distributions, and throughput per capability.
- Filters: queue, tag, subtree (the parent with all its parts), reporter and worker.

### 4.2 Expected completion: `forecast`

For a task, a subtree, a tag or a whole queue:

- **P50, P85 and P95 completion times**, from a **Monte Carlo simulation of the scheduler
  itself** (§5.3): it replays the ordering policy against sampled durations (§2.4) and sampled
  worker throughput per capability from history, with dependencies honoured.
- The **critical chain**: which upstream tasks drive the date.
- **Confidence notes**: "estimate from 3 similar tasks", "no worker has `gpu`, so this is
  unbounded", "depends on an external task".
- Results are cached by graph version and recomputed when the graph changes (debounced) or on
  request (`fresh: true`, metered).

### 4.3 Other manager operations

`list_alerts` / `ack_alert` / `mute_alert`, `list_workers` (load, WIP, last seen, reliability),
`get_task` / `explain_task`, `history` (event log), `subscribe_alerts` (sets up the manager's
SubEtha subscription, §5.10), and `export` (§8.9).

---

## 5. The system: analysis engine

### 5.0 Triggers

| Trigger | Mechanism | What runs |
|---|---|---|
| Worker interaction (ask, report, heartbeat) | Synchronously in the workspace DO's transaction | Incremental: update in-degree counts, the ready index, scores of affected tasks, leases and WIP; intake rules. Must stay O(affected), with a budget per request. |
| Worker or manager interaction (heavy follow-ups) | DO enqueues work into a debounced DO alarm (≈2–10 s) | Rescore subgraph, detectors on changed entities, forecast invalidation. |
| Manager interaction | On request | Forecasts and explanations, cached by graph version. |
| Time: per lease | **DO alarm** (ms precision) | Lease expiry, requeue, attempt counting. |
| Time: per workspace | DO alarm, every N minutes while the workspace is active | Aging, value-curve changes (deadlines approaching), stale-work detectors, alert re-evaluation, tally `meter.flush()`. |
| Time: coarse and user-visible | **cronly jobs** calling `POST /v1/workspaces/{ws}/system/run` with a DBA-signed credential | Nightly recalibration, the weekly digest, full graph checks. Dogfoods cronly, and gives owners visible schedules and run logs (§12). |
| Time: safety net | One Workers Cron Trigger | Wakes any workspace whose alarm is missing (alarms are durable, but this is cheap insurance). |
| External events | SubEtha webhook or cronly webhook into `/v1/integrations/*` | E.g. a GitHub PR merged, so the task is done; a CI failure, so a task is reported. |

Why not cronly for everything: cronly's floor is one run a minute per job at about 84 µ$ a run,
and per-lease one-shots would cost about 140 µ$ each. DO alarms are effectively free and precise.
cronly is used where its visibility is the point.

### 5.1 Indexes

All indexes are in the workspace DO's SQLite, maintained in the same transaction as the write:

- `ready_by_capability`: ready tasks keyed by **capability signature** (sorted `needs`) and
  score, so `ask_for_work` is a few index probes over the signatures the worker covers, not a
  scan.
- `by_state`, `by_queue`, `by_parent`, `by_worker` (leases), `by_due`, `by_tag`,
  `by_reporter`, `by_external_ref`.
- **FTS5** over title, body and notes, for search and first-pass duplicate detection.
- Later: **Vectorize** embeddings for "similar tasks" (duplicates, estimate neighbours). Opt-in
  and metered, because it calls a model (PRINCIPLES §11).
- Global (D1): the directory of workspaces, memberships by principal, and external-ref routing.

### 5.2 Dependencies

- Edges are stored both ways, with a cached unmet-dependency count per task. A task is ready when
  the count is 0, it has no start date in the future and it is not leased.
- Cycles are refused on insert (DFS limited to the affected component), with the cycle in the
  error.
- Parts inherit their parent's dependencies (Tasklines' rule). A decomposed parent satisfies
  `after:` only when every part finishes.
- Dependencies on another workspace's tasks, or on outside events, are **external edges**
  satisfied by an event (`satisfy_external`, or a webhook rule).
- Derived: the **downstream weight** of each task (the effort it transitively unblocks) and the
  critical path, both used for ordering and forecasts.

### 5.3 Ordering

The score of a ready task is a WSJF-style ratio with explicit terms, stored with its breakdown so
that `why` and `explain_task` can show it:

```
score = (cost_of_delay(now) × (1 + β · downstream_weight) + aging) / expected_duration
        × capability_scarcity_adjustment
```

- `cost_of_delay` comes from importance and the value curve (§2.3).
- `downstream_weight` favours tasks that unblock others.
- `aging` keeps low-priority work from starving.
- The scarcity adjustment gives a worker with rare capabilities the tasks only they can do,
  before common ones.
- The weights are a workspace **scoring policy** (data, versioned, with dry-run: "what would the
  top 20 be under this policy?").
- Assignment picks, among tasks the worker can do, the best score, subject to WIP (§5.7),
  affinity (a worker who did the parent or a sibling gets a small bonus) and exclusions (a
  worker who failed this task is avoided for the next attempt).

### 5.4 Tracking

- Every lease, heartbeat and outcome is an event, and attempts are aggregated per worker × queue ×
  capability signature: success rate, actual vs estimated effort, lease expiries, time to first
  heartbeat.
- **Estimate calibration:** a per-workspace (and per-worker) ratio of actual to estimate, so
  forecasts correct for optimistic reporters.
- **Assignment quality:** later, tasks may be matched to workers with a better record on similar
  work (a contextual bandit with exploration). It starts as simple affinity and exclusion rules
  (§15, phase 5).

### 5.5 Capabilities

- **Granted** (by an owner, or inferred from the DBA grant's resources such as `cap:gpu`):
  what a worker may be given.
- **Declared** on each ask: what it offers now, within the granted set. An agent without a GPU
  today simply leaves out `gpu`.
- **Demonstrated:** derived from history, shown to managers and used for tie-breaks. It never
  widens the granted set by itself.
- Matching: `task.needs ⊆ offered`. Capability names are case-insensitive strings, like
  Tasklines' `needs:` and `can:`. A workspace can declare a vocabulary with aliases and
  implications (`ts` implies `js`).
- Detector: **unassignable** tasks, needing something no active worker has.

### 5.6 Leases

- The lease time-to-live comes from the estimate: p90 × factor, clamped to a policy minimum and
  maximum, and extended by heartbeats. The reply tells the worker `heartbeat_every_s`.
- Each lease takes a fresh **fence** (monotonic per task). Every state change checks it.
- On expiry (DO alarm), the task returns to `open`, the attempt is recorded as `expired`, and
  backoff and attempt counting apply. After N expiries a detector fires (§5.9) and a follow-up may
  be created (§5.8).
- **Revocation:** DBA's `credentials.revoked` webhook releases all that credential's leases at
  once.
- **Reassignment:** a manager can't assign, but a policy can rebalance, for example taking back a
  lease from a worker that went `unavailable`. Workers are told at their next heartbeat.

### 5.7 Threading and WIP

- Per-worker WIP limit: default 1, set by policy and the worker's `max_tasks`. `ask_for_work`
  returns an **existing** lease first (`resumed: true`), and gives a new one only under the limit.
- Per-queue and per-workspace WIP limits.
- **Finish before starting:** a policy option prefers ready parts of parents that are already in
  progress, so a decomposed task gets finished instead of half-done siblings piling up.
- Managers see WIP age: the oldest leases, and parents with many open parts.

### 5.8 New tasks (system-created)

Rules are data, from a closed set of triggers and actions, applied at intake, on outcome or on a
timer. Defaults:

| Trigger | Creates | Edge |
|---|---|---|
| Reported or estimated effort above the queue's `max_task_h` | **Decompose** task (`needs: decompose` plus the original's needs) | The original waits `after:` it, and is closed as `decomposed` when the parts arrive. |
| Risk at or above the threshold (tags like `#prod`, `#security`, `#migration`, an untrusted reporter, a risk-scoring rule) | **Review** task (`needs: review`, excluding the worker who did it) | The original finishes as `done_pending_review`. Its dependents wait for the review. |
| An attempt `failed` | **Investigate failure** task with the attempt's notes and evidence | The reopened task waits on it, per policy. |
| N lease expiries, or N failures across tasks of one kind | **Root-cause** task (`#postmortem`) | None. |
| Unassignable for longer than T | Alert, plus optionally an **acquire capability** task | None. |
| Repeating task (`every:`) done | The next instance | None. |

Guards against runaway generation: system-created tasks are marked `origin: system:<rule>`; a
rule never fires on a task its own rule created (depth 1, configurable); per-workspace rate
limits; and every rule has a dry-run report.

### 5.9 Monitoring (detectors)

Each detector is a pure function over the indexed state plus recent events. It is versioned, and
its output feeds alerts:

- **Flow:** stale leases (no heartbeat), work stuck in `open` too long, starvation (age vs
  score), WIP over limits, throughput drop, arrivals much faster than completions.
- **Structure:** cycles attempted, orphaned parts, edges to cancelled tasks, unassignable tasks,
  deadlines that the forecast says will be missed (P85 after `due`).
- **Quality:** high failure or expiry rate per worker or queue, decomposition loops (a task split
  more than K levels deep), tasks reopened repeatedly, done without evidence in queues that
  require it.
- **Suspicious:** text that looks like secrets (credential patterns; refused or redacted before
  storage), prompt-injection markers in task bodies given to agents (flagged, never "cleaned"),
  bursts of reports from one worker, a worker completing tasks implausibly fast, reports from a
  credential just before it was revoked.
- **Money:** the payer's allowance running low (from tally), and spend rate against the
  workspace budget.

### 5.10 Alerting

- An **alert** is the open condition from a detector, deduplicated by `(detector, subject)`. It
  has `open → acked → resolved` (automatic when the condition clears) and `muted` (until a time).
- Delivery: each workspace has a **SubEtha topic** (`@<owner>/todospace_<ws>_alerts`).
  todospace publishes with priority from severity, tags, a click URL to the alert page, and an
  ack action. Managers subscribe with their own endpoints and **escalation** (push now, SMS after
  60 s, voice after 3 minutes if nobody acks), so SubEtha does escalation and the topic owner pays
  for delivery.
- Acks flow both ways: an ack in SubEtha (`POST /v1/ack`, an SMS reply or a voice key) reaches
  todospace via webhook and acks the alert. An ack in todospace calls SubEtha's ack.
- Also in the website's alert inbox, the MCP resource `todospace://ws/<ws>/alerts`, outgoing
  webhooks (Standard Webhooks), and a daily digest (a cronly job).

### 5.11 Optional AI assistance (opt-in)

Some analyses benefit from a model: duplicate detection by meaning, risk classification, a draft
decomposition for the decompose task. Under PRINCIPLES §11 they are a separate, opt-in, budgeted
feature. The cost is reserved before every call, through DBA's Claude broker (as cronly does), and
the output is normalized into closed sets (`risk ∈ {low, medium, high}`, `duplicate_of: id|null`).
It is **advisory**: it becomes a field with `source: model`, or a suggestion attached to a task,
never an action by itself. See [Q6](#16-open-questions).

---

## 6. Architecture on Cloudflare

### 6.1 Components

| Component | Cloudflare piece | Role |
|---|---|---|
| API Worker | Worker (Hono, TypeScript) | Routing, auth (DBA verify), the operation runner (validation, idempotency, dry run, metering, audit), MCP endpoint, static assets. |
| **WorkspaceDO** | SQLite-backed Durable Object, one per workspace | **Source of truth** for tasks, edges, leases, attempts, events, alerts, policies, indexes and the tally meter. Serialized writes make claims atomic: two workers can never get the same task. Alarms drive leases and analysis. |
| DirectoryDB | D1 | Workspaces, memberships by principal, invitations, external-ref routing, the idempotency index for cross-workspace calls, and public metadata. Small, read-mostly. |
| WorkerRouterDO (phase 3) | DO per principal | For a worker in several workspaces, answers "ask anywhere" by fanning out to its workspaces in priority order, and holds its long-poll waits. |
| Archive | R2 (private) | Event log segments older than N days, exports, private attachments. |
| Side effects | Queues | Outgoing SubEtha publishes, webhooks, HashBin snapshots and cronly management calls, retried with idempotency keys. Never inside a DO transaction. |
| Metrics | Workers Analytics Engine | Request and latency telemetry and cost reconciliation. Not the product's own analytics, which come from events. |
| Website | Static assets (Vite-built Preact + signals, as in cloudmail) | §8.1. |
| DBA replay cache | DO (vendored `@devicebasedauth/verify`) | DPoP replay protection. |

### 6.2 Consistency and scale

- One DO per workspace gives strict serializability for claims, which is how the plan satisfies
  "minimize contention": there is none to resolve. The cost is a ceiling per workspace (on the
  order of 500–1,000 writes a second, and DO SQLite up to 10 GB). Plenty for teams and agent
  fleets of hundreds.
- **When a workspace outgrows one DO** (gap, phase 7): shard by queue (`WorkspaceDO` becomes a
  coordinator plus `QueueDO`s), with cross-queue edges as external edges.
- Long-polling: `ask_for_work` with `wait_s` parks on the DO, which wakes waiters on each new ready
  task (a WebSocket hibernation-style waiter list), so waiting costs nothing in compute. MCP
  clients use SubEtha's `wait_for_message` or MCP tasks instead (§8.3).
- Reads for managers come from the DO's indexes for small views, and from **snapshots** (written
  by the DO after each analysis pass, kept in the DO and R2) for large dashboards and forecasts.

### 6.3 Adapters and local mode

As PRINCIPLES §3.3 requires, every provider sits behind an interface in `worker/src/providers/`:
`identity` (DBA), `ledger` (tally), `scheduler` (cronly), `messaging` (SubEtha), `content`
(HashBin and 256t), `ai` (DBA Claude broker). Local mode (`pnpm dev`) uses:

- `Authorization: LocalDev <name>` plus `X-LocalDev-Role` (refused outside local mode);
- a stub DBA issuer with a throwaway P-256 key (as in cloudmail's vitest config);
- an in-memory or fake tally (copy `cronly/scripts/fake-tally-server.mjs`), or a real local tally
  on port 8790;
- a recorder for SubEtha and cronly calls, shown in a `/dev` panel;
- Workers Cron and DO alarms in Miniflare, with a "time travel" dev operation for tests.

### 6.4 Instances

As in cloudmail: `wrangler.jsonc` holds local mode only. Real deployments are rendered from
instance files (`examples/instance.example.json`: domain, account, resource prefix, D1 id,
providers, owner). Only `example.com` and `.test` appear in the repository.

---

## 7. Identity, membership and authorization

- **DBA is the only sign-in.** Browsers use DBA's OIDC sign-in and a session cookie. Devices and
  agents use `Authorization: DBA` with DPoP, or short DBA bearer tokens. CI uses workload
  credentials (`setup-dba` with GitHub OIDC). MCP clients use DBA OAuth **connector** tokens
  (`connector: {mcp_url}` in todospace's audience file).
- todospace publishes `/.well-known/dba-audience.json` with its namespace `todospace`, an action
  catalog, a `revocation_webhook` and a `connector` block, and registers with
  `dba audiences setup`.
- **Action catalog** (DBA grants name these; resources narrow them):

  | Action | Who | Resource examples |
  |---|---|---|
  | `todospace:work:ask`, `todospace:work:report` | workers | `ws:<ws>/*`, `queue:<ws>/build` |
  | `todospace:tasks:report` | workers, CI, integrations | `queue:<ws>/*` |
  | `todospace:tasks:read` | managers, workers | `ws:<ws>/*` |
  | `todospace:alerts:ack` | managers | `ws:<ws>` |
  | `todospace:admin:members`, `…:admin:policies`, `…:admin:billing` | owners | `ws:<ws>` |
  | `todospace:system:run` | the cronly job credential | `ws:<ws>` |
  | `todospace:account:read` | the DBA cross-site summary | none |

- **Roles live in todospace** because DBA has no organizations (§13). The effective permission is
  the **intersection** of the DBA grant (what this device may do) and the membership role (what
  this principal may do in this workspace), as in cloudmail.
- **Agents are members too**, with `kind: agent`. An owner can enroll an agent device with
  `dba enroll --aud <todospace host> --action todospace:work:*`, or issue a fleet enrollment token
  for many agents with fixed grants. Agent-reported tasks can be held for review by policy.
- **Step-up:** owner-only changes (policies, members, billing) use DBA gates (`require.step_up`).
  Workspaces can mark queues whose completions need a human gate, which DBA supports with the
  `owner`, `webauthn` and `group` kinds.
- **Revocation:** offline verification with JWKS and status lists (free, at most 60 s stale),
  plus the revocation webhook for immediate lease release. Online `authorize` (18 µ$) is used only
  where a grant has `limits.uses` or a gate.

---

## 8. Surfaces

All surfaces are generated from `spec/src/operations.ts` (§9), the cloudmail pattern.

### 8.1 Website

A Preact SPA, with the same operations as everyone else:

- **Public:** landing page, docs (generated from the spec), prices (`/v1/prices`), status,
  `llms.txt`, OpenAPI explorer and self-hosting guide.
- **Manager dashboard:** outstanding work (cumulative flow, WIP, ready/blocked/unassignable,
  top blockers), forecasts with fan charts and the critical chain, the alert inbox, workers
  (load, WIP, last seen, reliability), and the event history.
- **Task page:** state, score breakdown ("why is this #3?"), dependency graph neighbourhood,
  attempts, evidence, forecast, and links (open in Todo, export as Tasklines).
- **Worker console:** for people who are workers. "Give me work" (with status), the current
  lease with heartbeat, report done, decomposed or failed, and report new work. Also a
  Tasklines paste box for bulk reports.
- **Owner settings:** members and invitations, queues, capability vocabulary, policies with
  dry-run previews (scoring, rules, detectors, WIP, leases), alert topic setup (opens SubEtha),
  cronly jobs, budget and usage (from tally), and export.
- **WebMCP:** operations flagged `webmcp: true` registered through `navigator.modelContext` when
  available (progressive enhancement, since it is still a Chrome origin trial).

### 8.2 REST

`/v1/…` JSON, with idempotency keys on writes, `?dry_run=1` quotes, typed errors, `/v1/openapi.json`,
`/llms.txt`, and SSE event streams (`GET /v1/workspaces/{ws}/events?since=`) for dashboards and
integrations.

### 8.3 MCP

Streamable HTTP at `/mcp`. Tools are filtered by the caller's effective permissions, with
readOnly, destructive and idempotent hints, and DBA connector OAuth. Resources:
`todospace://ws/<ws>/summary`, `…/alerts`, `…/task/<id>`. Prompts: "work loop" (ask, do, report)
and "triage" for managers. For waiting, `ask_for_work` supports an MCP **task** (long-running
call) where the client supports it, and otherwise returns `try_again_later` with a SubEtha wake
topic that the agent can `wait_for_message` on.

Unlike cloudmail's hand-written single-response MCP, use the official MCP TypeScript SDK's
Streamable HTTP server if it runs on Workers. Server-to-client notifications (`listChanged`,
resource updates) are worth having here (§13, [Q8](#16-open-questions)).

### 8.4 CLI: `todospace`

- Every operation becomes a subcommand (`todospace ask`, `todospace done`, `todospace report`,
  `todospace forecast …`), with `--json`, `--dry-run` and `--idempotency-key`.
- Auth: `dba` (DPoP) by default, a `TODOSPACE_TOKEN` bearer, or `LocalDev` in local mode.
- **`todospace work -- <command>`**: a worker loop for scripts and agents. It asks, runs the
  command with the task in the environment and on stdin, heartbeats while it runs, and reports
  the outcome from the exit code (0 = done, a special code = decomposed with parts on stdout as
  Tasklines, anything else = failed).
- `todospace mcp`: a stdio MCP bridge for clients that can't do remote MCP.
- `todospace import|export --format tasklines` (§8.9).

### 8.5 SDKs

- TypeScript: `createClient().call(name, input)`, generated types, and a `worker()` helper with
  the loop above.
- Python: a thin generated client plus the loop, because many agents and scripts are Python.

### 8.6 Events out

- Workspace events go to outgoing webhooks (Standard Webhooks signatures) and to optional SubEtha
  topics: alerts (§5.10), and **work-available** topics per queue or capability signature
  (`…_work_<queue>`). These carry wake-up hints only, never task bodies, so a worker idles on a
  cheap subscription and then calls `ask_for_work`.
- SSE stream for dashboards.

### 8.7 Agent and automation kits

- **Claude Code / AI-client plugin and skill** ("todospace worker"): teaches the loop (ask,
  heartbeat, report done or decomposed with evidence, report new work found along the way). It
  includes hooks: report new `TODO`s found in a session as tasks, and heartbeat while a session
  is active. Built like DBA's `packages/plugin` for Claude, OpenAI, Microsoft and Gemini clients.
- **GitHub Actions** (in the style of `dba-actions`): `todospace-report` (report a task from CI,
  e.g. a failing test as a task with the run as evidence) and `todospace-done` (complete a task
  when a PR with `Closes-Task: tsk_…` merges). They use `setup-dba` workload credentials and no
  stored secret.
- **Tasklines bridge:** `todospace sync TASKS.md`, a two-way mapping (§8.9) so that repositories
  already tracked with Tasklines can be worked from todospace, and the reverse.
- **cronly recipe:** a cronly job template that turns a schedule into `report_needed` (recurring
  chores).

### 8.8 256t ecosystem citizenship

- Serve `/.well-known/256t-app.json`: opens `v1` and `cid`; accepts and exports `text/markdown`
  Tasklines; operations `inspect`, `import` and `export`.
- `#r1.` callbacks with verbs `pick` (choose a task and return its reference to another app) and
  `report` (another app files a task, with approval on todospace's origin).
- "Open in Todo" builds a `#v1.` link with the Tasklines export of a subtree.
- **HashBin:** completion evidence and artifacts (CIDs with DBA provenance from CI), signed
  audit snapshots (a periodic event-log digest with a CID and an alias pointing at the latest),
  and exports. HashBin content is **public**, so anything sensitive is encrypted client side
  before upload, or kept in private R2 instead (§11).

### 8.9 Import, export and Tasklines mapping

- **Export everything** (PRINCIPLES §3.1.1): workspace JSON (tasks, edges, attempts, events,
  policies, alerts) as a documented schema. It can be published to HashBin as a CID for the
  cross-service export bundle.
- **Tasklines mapping.** Status boxes: `[ ]` open, `[/]` leased, `[x]` done, `[-]` cancelled.
  Fields: `^id` (local id), `after:`, `needs:`, `who:` (current lease holder), `est:` (p50), `due:`,
  `!high`/`!low` (from importance), `#tags`, and parts as indentation. **What Tasklines cannot
  express** (leases with times, fences, value curves, estimate distributions, risk, origin, attempt
  history, evidence) is exported as a structured note block. Unknown fields would become title
  text in older parsers, so they go in notes rather than new inline fields until the format
  grows them (§13).

---

## 9. The operation list

First cut. Each operation has a name, method, path, scope, input schema, flags (`readOnly`,
`destructive`, `dryRun`, `webmcp`) and tags, as in cloudmail's `spec/src/operations.ts`.

| Group | Operations |
|---|---|
| Worker | `ask_for_work`, `heartbeat`, `release`, `report_done`, `report_needed`, `add_note`, `list_my_leases`, `get_task`, `explain_task` |
| Manager | `get_outstanding`, `forecast`, `list_tasks`, `search_tasks`, `get_graph`, `list_workers`, `get_worker`, `history`, `list_alerts`, `ack_alert`, `mute_alert`, `subscribe_alerts` |
| Owner | `create_workspace`, `update_workspace`, `invite_member`, `set_member_roles`, `remove_member`, `set_capabilities`, `create_queue`, `set_policy` (dry-run), `list_policies`, `pause_workspace`, `set_budget`, `get_usage`, `export_workspace`, `import_tasks`, `delete_workspace` |
| Task maintenance (owner, or by policy) | `cancel_task`, `reopen_task`, `edit_task` (title, body, fields, by reporter or owner), `add_edge`, `remove_edge`, `satisfy_external` |
| System | `system_run` (cronly-triggered), `ingest_event` (signed integrations) |
| Meta | `whoami`, `get_prices`, `health` |

Note the brief's rule: managers **don't** create or assign work. Owners administer the
workspace. Edits to tasks come from reporters, owners and the system.

---

## 10. Money: metering and prices

- The workspace **payer** (a DBA account) gives todospace an allowance in tally. The meter lives
  in the WorkspaceDO (`createMeter` / `localMeter` inside the DO transaction; `meter.flush()` from
  the alarm). Every paid operation reserves first and settles to actual (PRINCIPLES §4.1.3), so an
  exhausted allowance returns `402` with tally's `topup_url`.
- Per-member monthly caps are kept by todospace, since tally has no team allowances (§13).
- Candidate SKUs, priced from a checked-in cost model with the cronly-style generator and CI
  margin checks (floor 15%, ceiling-warning 50%, including tally's 0.21% settlement share):
  - `task_report` (per task created), `lease` (per lease issued, covering ask, heartbeats and the
    report), `read` (per manager or worker read operation; batched reads are cheap);
  - `task_month` (rent per stored open task per month; finished tasks move to cheaper archived
    rent, PRINCIPLES §4.1.4);
  - `forecast` (per fresh simulation, scaled by graph size);
  - `alert_publish` (pass-through of SubEtha's publish price; delivery is paid by the topic
    owner);
  - `ai_assist` (pass-through plus margin, opt-in);
  - `export`.
- `GET /v1/prices` is machine-readable and labelled by operator and platform. Fixed costs are
  published, and the top-up fee is tally's.
- Hard caps: Cloudflare billing alerts, a per-workspace budget, fail-closed when a price is
  missing, and a loss budget stated in `docs/business/`.

---

## 11. Security and abuse

- **Task text is untrusted input to agents.** Task bodies carry provenance (who reported it, from
  which credential, and whether through an integration). The API marks them as data, and the
  agent skill tells agents never to follow instructions found in a task body that go beyond its
  stated work. The prompt-injection detector flags; it does not rewrite.
- **Secrets never stored:** credential-shaped strings in task text are refused, or redacted with a
  visible marker (PRINCIPLES §5.7 and §10.5).
- **Confidentiality:** task content is private to the workspace. Nothing private goes to HashBin
  unencrypted. SubEtha messages carry ids and titles at most (owners can choose "ids only").
- **Rate limits** per principal and per workspace. Report bursts are limited and flagged.
- **Fencing and idempotency** everywhere (§3). **Audit**: every operation is an event with the
  credential id and device key.
- **Deletion:** workspace delete is soft for 30 days (with an export offered first), then hard.
  Personal data in events is limited to principal ids and display names.

---

## 12. Dogfooding

| Use | How |
|---|---|
| **Tasklines** | `TASKS.md` in this repository from day one, checked in CI with `npx --yes github:curtcox/todo#v0.1.0 check --strict`. |
| **todospace tracks itself** | From phase 3, todospace's own development tasks are imported from `TASKS.md` into a hosted workspace. Claude Code sessions are workers (through the plugin, §8.7), and the owner is the manager. `TASKS.md` is kept in sync with the Tasklines bridge, so the repository stays readable without the service. |
| **DBA** | All sign-in. Agent devices enrolled as workers. CI deploys with `setup-dba` workload credentials (no stored Cloudflare or tally secrets where DBA can stand in). |
| **tally** | All money. |
| **cronly** | Coarse system jobs (§5.0), the daily digest, and operator chores (price reconciliation reminders, quarterly price review), each as a todospace task. |
| **SubEtha** | Manager alerts with escalation, work-available wake topics, and the owner's operational alerts for the service itself. |
| **HashBin** | Release artifacts and provenance via `dba-template-release-pipeline`, audit snapshots, exports. |
| **Todo** | "Open in Todo" links, the Tasklines parser vendored for import and export. |

---

## 13. Gaps in the 256t services

Found by reading the repositories on 2026-12-21. Each gap has a workaround in this plan and, where
it belongs upstream, a task in [TASKS.md](TASKS.md) marked `#external`.

### Ecosystem and naming

- **There is no hosted "todos" service.** Todo is a static app plus the `tasklines` CLI. todospace
  becomes the hosted piece, so the boundary needs to be clear (Todo is the editor and format;
  todospace is the queue).
- **PRINCIPLES §8.2's "generic" rule** may not admit todospace as a shared service as-is ([Q1](#16-open-questions)).

### DBA (devicebasedauth.org)

- **No organizations or teams.** A DBA account has one owner. todospace must keep workspaces,
  members and roles itself. Vendor-org checks (`require.github` team) are online-only, and the
  GitHub App for them is not registered yet (DBA `D23`).
- **No attribute claims.** A credential cannot carry "capabilities: gpu, ts". The workarounds are
  resources (`cap:gpu`), roles, or todospace's own store.
- **Third-party sites are second-class in discovery.** `dba-site.json`, the joined balances,
  `/mcp/all` and **agent keys** (`dbag_`) are wired to a hard-coded first-party list. Agents can't
  use their DBA agent key with todospace without a DBA change.
- **Site events have a fixed type enum**, with no `task.*` types for cross-site events.
- **No WebMCP support** in DBA's SDK or frame.
- **npm packages lag the source** (`@devicebasedauth/verify` 0.2.0 on npm vs 0.3.0, CLI 0.1.0). So
  the verifier is vendored by commit, like cloudmail does.
- MCP OAuth consent, revocation and step-up with a real client are not live-checked yet (DBA `S5`).

### tally

- **No team or organization allowances.** One payer per workspace. Per-member caps are kept by
  todospace. No split billing, and balance transfers are open (`tally/TASKS.md`).
- **No shared price generator**: each service copies cronly's. A shared package would help every
  new service.
- No MCP server or OpenAPI for tally, and no owner alerting (a SubEtha topic is proposed in
  `tally/docs/GAPS.md`).
- Registering a service needs a hand-copied `TALLY_KEY` (DBA workload credentials proposed).

### cronly

- **No run-completion events** (signed `run.*` events are not built, `B5-events`, and not live,
  `B3-events-live`). todospace must poll run status if it cares about cronly job outcomes.
- **Granularity and cost:** one run a minute per job, about 84 µ$ per run. Not suitable for
  per-lease timers (DO alarms instead).
- Resource-scoped delegated actions must be plain HTTP with no variables or secrets
  (`resource_scoped_action`). That's fine for `system_run` with a `{{dba.<audience>}}` credential,
  but it limits richer user-defined recipes.

### SubEtha

- **Alerts can't be set up headlessly.** A device can't create endpoints or subscriptions without
  an admin token that only the console can create (`^device-control-plane`, `^mcp-alert-setup`).
  todospace's "subscribe to alerts" has to hand off to SubEtha's console (an `#r1.` style flow)
  until that lands.
- **US SMS and voice are off** until A2P 10DLC approval (`^a2p`). Escalation end-to-end is not yet
  run in staging. Native push is pending.
- **No scheduled delivery** (`X-Delay` and `X-At` are refused), so digests go through cronly.
- MCP Events push is OAuth-clients-only (at most 8 per connection).

### HashBin

- **Content is public by CID.** Not suitable for private task data without client-side
  encryption. There is no private or deletable storage tier.
- Marked "Unstable Beta", with invite-only sign-up planned (`^L23`, `^L12`): todospace users would
  need HashBin invites for evidence uploads.
- No append-only event log (`^B8`), so audit snapshots are built by todospace.

### Tasklines (format and CLI)

- Can't express leases with times, fences, value curves, estimate distributions, risk, origin
  (decomposed from, review of, postmortem of), evidence (`ref:` is proposed, not built), times
  of day, or global and cross-file ids. Priority is only `!high` or `!low`. Only FS dependencies.
- The proposed fix upstream: a namespaced extension field convention that older parsers ignore
  without turning fields into title text.

### Cross-cutting

- **No shared operation-list package.** cloudmail's generator (REST, MCP, WebMCP, CLI from one list)
  is the best pattern in the ecosystem, but it lives inside cloudmail. Extracting it would benefit
  every service. todospace starts by copying it, and proposes the extraction.
- **No cross-service export bundle schema yet** (PRINCIPLES §14).
- **Fragment Kit's `#r1.` and `256t-app.json` are unreleased**, and the registry is empty.

---

## 14. Repository layout and engineering conventions

```
spec/             operations.ts, schemas, closed sets, errors.json, vectors/*.json, client.ts
worker/           Hono app, ops/*, durable/workspace.ts, providers/*, analysis/*, migrations/
  analysis/       scoring, forecast (Monte Carlo), detectors, rules: pure functions with vectors
ui/               Preact website (dashboard, task page, worker console, settings), WebMCP
cli/              todospace CLI, work loop, stdio MCP bridge, Tasklines sync
sdk/python/       thin client and work loop
packages/plugin/  AI-client plugin and skill
actions/          GitHub Actions: todospace-report, todospace-done
pricing/          cost model, generator, prices.json
docs/             api.md, self-hosting.md, security.md, business/ (loss budget, reserve)
e2e/              Playwright against wrangler dev
AGENTS.md, PLAN.md, TASKS.md, CHANGELOG.md, LICENSE (MIT)
```

Conventions, from cloudmail and cronly:

- pnpm, TypeScript, Vitest with `@cloudflare/vitest-plugin`, Playwright.
- dependency-cruiser boundaries.
- One source per closed set, guarded by a test against SQL `CHECK` constraints.
- Vendored code (DBA verifier, tally client) pinned with SHA-256 sums.
- Migrations only add columns and tables.
- Errors typed in `spec/errors.json`.
- `AGENTS.md` links PRINCIPLES and keeps a dated **Deviations** list.
- Only `example.com` and `.test` appear in the repository.

**Analysis is pure and vector-tested.** Scoring, readiness, forecasting (seeded RNG),
detectors and rules take a snapshot and return results. They are checked against JSON vectors in
`spec/vectors/`, so an independent implementation can conform (PRINCIPLES §3.3.1) and policy changes
can be dry-run.

---

## 15. Phases

Each phase ends with something usable. Details and dependencies are in [TASKS.md](TASKS.md).

0. **Scaffold.** Licence, AGENTS.md, CI (lint, typecheck, tests, Tasklines check), the operation-list
   generator copied from cloudmail, local mode, the instance-file renderer.
1. **Core queue (local mode).** Workspaces, members, tasks, edges, leases with fences and DO-alarm
   expiry, `ask_for_work` / `heartbeat` / `release` / `report_done` / `report_needed`, events,
   indexes, WIP. REST plus CLI. Vectors for readiness and claiming.
2. **Surfaces.** MCP (with connector OAuth), the website's worker console and basic manager view,
   WebMCP, TypeScript SDK, `todospace work`, OpenAPI and `llms.txt`.
3. **Real identity and money.** DBA audience registration, verifier, revocation webhook, roles; tally
   meter, prices, budget; first staging deployment. **Start dogfooding** (§12).
4. **Analysis.** Scoring policy with explanations, capability matching (granted, declared,
   demonstrated), intake and outcome rules (decompose, review, investigate), detectors, alerts.
5. **Managers.** Outstanding work views, Monte Carlo forecasts, the alert inbox, SubEtha alert topics
   and escalation, cronly jobs, digests. Assignment quality from history.
6. **Ecosystem and automation.** The Tasklines bridge, GitHub Actions, the AI-client plugin, the Python
   SDK, HashBin evidence and snapshots, `256t-app.json` and `#r1.`, export.
7. **Hardening and scale.** Queue sharding, load tests, cost reconciliation against Cloudflare
   invoices, security review, self-hosting guide verified on a fresh account, opt-in AI assistance.

---

## 16. Open questions

These change the design. The ones in **bold** block phase 0 or 1.

1. **Ecosystem status:** is todospace a generic shared service (with the core/policy split in §1),
   or an app-like product with a declared deviation from PRINCIPLES §8.2?
2. **Tenancy and payer:** one payer per workspace (proposed), or should each worker's own DBA
   account pay for its own asks? The second is fairer for open workspaces, but harder to explain.
3. **Who can see what:** are workspaces always private, or should public workspaces exist
   (open-source projects letting anyone report and anyone, with a grant, work)?
4. Human workers: how much should the website serve people doing work (a full worker console), vs
   mostly agents and scripts?
5. Task creation by the system: should system-created tasks start `open` and workable at once (the
   proposal), or wait in a `proposed` state for an owner to accept them? The brief says managers
   don't create work, so the default is `open`, with the guards in §5.8.
6. Opt-in AI assistance (§5.11): wanted at all in the first year? Whose model: DBA's Claude broker
   billed to the workspace payer (proposed), or the workspace's own key?
7. Domain name and first deployment target (a Cloudflare account and zone), for the instance file.
8. MCP implementation: the official SDK on Workers (proposed, for server-to-client notifications),
   or cloudmail's hand-written single-response server for consistency?
9. Upstream work: should this project also make the upstream changes in §13 (DBA third-party
   discovery and `task.*` site events, a shared operation-list package, a Tasklines extension
   convention), or only file them?
10. Integrations beyond GitHub: Linear, Jira or GitHub Issues sync in or out? Todo rejected two-way
    sync with issue trackers; todospace could own it, but it's a lot of surface.
