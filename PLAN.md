# todospace: plan

A hosted task-management system for three actors:

- **Workers** (people, AI agents, scripts and CI jobs) ask for work, report work done or broken
  down, and report work that needs doing.
- **Managers** watch. They do not create or assign work. They want to know how much is left and
  when a given item will be done.
- **The system** analyses the work all the time, triggered by workers, managers and the clock. It
  keeps indexes, dependencies, ordering, leases, capabilities, WIP limits and history. It creates
  follow-up tasks, watches for trouble and alerts managers.

The brief describes one system. todospace hosts **many**: each **organization** is a tenant with its
own system, meaning its own tasks, members, payer, policies, analysis and alerts. Nothing is ranked,
forecast or alerted across organizations, and there is no global system.

It runs on Cloudflare. It uses the 256t ecosystem services for identity (devicebasedauth.org, "DBA"),
money (tally), time (cronly), messaging (SubEtha) and content (HashBin and 256t), and the
Tasklines format from Todo. It provides a website, REST, MCP, WebMCP, a CLI, an SDK and agent
plugins, all generated from **one operation list**.

**Status:** plan only. Nothing is built. Work is tracked in [TASKS.md](TASKS.md) (Tasklines). The
owner's decisions of 2026-12-21 are recorded in [§16](#16-decisions-and-open-questions), with the
questions still open.

**Names used here.** "Crony" in the brief is **cronly** (cronly.org). "todos" is **Todo**
(curtcox/todo) and its **Tasklines** format and `tasklines` CLI. Todo is a static app, not a hosted
service, which matters for §13.

**Instance.** The hosted instance is **todospace.org**, on the owner's usual Cloudflare account.
The code stays generic: domains are configuration (PRINCIPLES §3.2), so examples and tests use
`example.com`, and the todospace.org instance file lives with the owner, not in this repository
(§6.4).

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
16. [Decisions and open questions](#16-decisions-and-open-questions)

---

## 1. Principles and position in the ecosystem

todospace follows the 256t
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md):
MIT licence, a written spec with conformance vectors, providers behind adapters, a local mode with
no third-party accounts, self-hosting, a user export, prepaid reserve-then-settle pricing through
tally inside the 15–50% margin band, immutable `/v1/`, typed errors, and DBA as the identity layer.

**todospace is a generic shared service** (decided 2026-12-21). PRINCIPLES §8.2 admits a new
shared service only when it is *generic*: "its API knows nothing about any particular app's
document types". A task queue with leases, dependencies and capabilities is generic: a task is
opaque text plus fields, much as a SubEtha message is. Its opinions (scoring, forecasting,
auto-created tasks) are kept generic like this:

- The **core** (tasks, edges, leases, capabilities, events) is a generic, specced service with
  vectors. Its API knows no app's document types. Task bodies are opaque Markdown, plus typed
  attachments by CID.
- The **policies** (scoring, auto-task rules, detectors) are data that each organization can see and
  change, not hidden behaviour.
- The **website** is a client of the public operation list, with no private routes.

So no deviation from §8.2 is declared. todospace must still meet every §8.3 requirement of a
shared service: spec and vectors, adapters, self-hosting, prices, immutable versions and typed
errors. Fragment Kit should be able to reach it like the other services (§13).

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
   later is the expensive part. Every row and every route is scoped to an organization.
5. **One operation list.** No surface-only routes. The UI, MCP, WebMCP, CLI and SDK all call the
   same operations, so they cannot drift.

---

## 2. Domain model

All entities live inside an **organization**: a tenant with its own tasks, members, policies, payer,
alert topic and system (one OrgDO, §6.1). An organization may have **queues**, which are named partitions such as `build`,
`docs` and `ops`. A queue groups tasks for capability defaults, WIP limits and DBA resource
scoping (`queue:<org>/<queue>`).

### 2.1 Entities

| Entity | Key fields | Notes |
|---|---|---|
| **Organization** | `org_id`, name, visibility (`private`/`public`), owner `acct`, payer `acct`, policies, alert topic, created | One payer per organization pays for it through tally (§10). Public organizations: §2.5. |
| **Member** | `org_id`, principal (DBA `acct`, or a device `dk` for a single agent), roles (`owner`, `manager`, `worker`), queues (every one unless limited), display name, kind (`human`/`agent`/`workload`) | DBA has no organizations, so todospace owns membership (§7, §13). |
| **Worker profile** | member, declared capabilities, granted capabilities, demonstrated capabilities, WIP limit, availability (now/until, weekly window plus time zone), last seen, reliability stats | Declared on each ask; granted by an owner; demonstrated from history. |
| **Task** | `task_id` (ULID), `org_id`, queue, title, body (Markdown, opaque), state, `needs` (capabilities), importance, value curve, due, estimate (distribution), risk, origin, parent, `created_by`, `reported_by`, tags, external refs, evidence refs, what it asks (§3.3), `version` | §2.2–§2.4. |
| **Edge** | from, to, kind (`after` FS, plus `start-after` SS later), lag | Dependency graph. Cycles are refused on insert. |
| **Lease** | `lease_id`, task, worker, issued, expires, heartbeat, `fence` (monotonic per task), attempt number | One live lease per task (contention is impossible by construction, §6.2). |
| **Attempt** | task, worker, lease, start, end, outcome (`done`, `decomposed`, `failed`, `released`, `expired`, `revoked`), effort reported, result, notes, evidence | The history behind estimates, forecasts and assignment quality. |
| **Event** | seq, org, time, actor, type, subject, data | Append-only. The source of every view, webhook and export. |
| **Alert** | id, org, detector, severity, subject, dedup key, state (`open`, `acked`, `resolved`, `muted`), first/last seen, count, explanation | Delivered through SubEtha (§5.10). |
| **Policy** | org, kind (`scoring`, `rule`, `detector`, `wip`, `lease`), versioned JSON | Data, not code. Every change is an event. |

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
  whether the task reopens (retry with backoff, up to N attempts) or stays failed. Today it always
  reopens, and the system may add a task to help it on (§5.8).
- A task is cancelled or reopened by whoever reported it, or an owner (owner decision 2026-12-22).
  Cancelling one cancels its unfinished parts and takes back their leases, and frees what waited for
  it. Reopening one blocks what waits for it again; a task that was split is reopened by its parts.
- They may also change an unfinished task: what it says (`edit_task`), and what it waits for
  (`add_edge`, `remove_edge`). While a worker holds it, its queue, needs and start stay as they are.

### 2.3 Importance and the value of time

The brief asks for ordering by "the relationship between task completion time and task
benefits". Each task carries:

- `importance`: a value on a small closed scale (1–5), or a number in organization-defined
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

### 2.5 Public organizations

Decided 2026-12-21: public organizations exist, and **reporting work always costs money**, even
for outsiders.

| | Private organization | Public organization |
|---|---|---|
| Read tasks, outstanding work, forecasts | Members only | Members. Anyone, signed in or not, reads a copy of the tasks at `/o/<organization>` (`get_public_page`), for which the organization pays by the month (`public_org_month`). Live, paid reads for people who are no members are not built (^public-reads). |
| Report work (`report_needed`) | Members, paid by the organization's payer | Members, paid by the payer. **Anyone else signed in with DBA, paid from their own tally allowance** (`task_report`). No allowance means `402` with a top-up link. |
| Work (`ask_for_work`) | Members with the worker role | Members by default. The owner may open chosen queues to any signed-in worker (`open_work`); those leases are paid by the payer. |
| Storage rent of reported tasks | Payer | Payer: the tasks are in its queues. Owners can cap outsider reports per reporter and per day, and block reporters. |

- **The copy** has totals, when the work will be done, the latest 200 unfinished tasks and 50 done in the
  last 30 days, each with its title, text, queue, state and what it waits for. It never has members,
  workers, leases, notes, evidence, events, alerts, spending, or what is not yet accepted
  (`worker/src/org/public.ts` names each field). The organization's object makes it, a minute after a
  change and at most every 15 minutes, and keeps it in D1: visitors never reach the object. It is
  gone as soon as the organization is private, deleted or paid for by nobody.
- It is listed nowhere, search engines are asked not to index it, and visitors who are not signed
  in are limited by address. Making an organization public takes its name, a fresh approval and a payer.
- Paying to report is also the main spam control: it costs a little to report, and nothing to read.
- An outsider's report waits in the state `reported` until an owner accepts it (`accept_task`, which can
  set its importance) or cancels it (owner decision 2026-12-25). Until then it is given to nobody,
  counts in no forecast or alert about untaken work, and only members and its reporter can read it.
- An outsider reports one task at a time, with its title, body and queue and nothing else, and only to
  a queue an owner has opened (`create_queue`'s `outsiders`); none is at first. When nobody pays for the
  organization it takes no reports, since it could not pay to keep them.
- Of an organization's tasks, an outsider's calls reach those they reported, with whichever of their
  agents: to read them, and to cancel them until they are accepted.
- The caps are in the rule policy: `outsider_a_day` for each reporter with their agents, 5 by
  default, and `outsiders_a_day` for all, 50. `block_reporter` stops one altogether.
- Everything in a public organization is visible, so the report form and API warn before
  submitting, and credential-shaped text is refused (§11).

## 3. Worker protocol

Each call below is an operation (§9), so it is the same over REST, MCP, CLI and SDK. All writes
take an `Idempotency-Key`.

### 3.1 Ask for work: `ask_for_work`

**Request**

```jsonc
{
  "organization": "org_…",          // optional when the worker belongs to one organization
  "queues": ["build", "docs"],  // optional filter
  "status": {                   // all optional
    "capabilities": ["ts", "tests", "gpu"],  // offered now; at most what is granted (§5.5)
    "available_until": "2026-12-21T23:00:00Z",
    "max_tasks": 1,             // the worker's own WIP limit for this ask
    "load": 0.3,                // 0..1, a self-reported hint
    "max_effort_h": 2,          // "only give me something that fits"
    "note": "low on tokens"
  },
  "wait_s": 20                  // long-poll up to this long (≤ 25 s; longer waits over MCP, §8.3)
}
```

**Responses.** They form a closed set, typed in `spec/errors.json` and the response schema:

| Outcome | HTTP | Body |
|---|---|---|
| `task`: work to do | 200 | `{outcome:"task", lease:{id, fence, expires, heartbeat_every_s}, task:{…, why}, resumed: bool}`. `resumed: true` means a task the worker already holds (§5.7): an existing lease comes back **before** any new one. `why` explains the choice (§5.3). |
| `auth_failure` | 401 / 403 | `code` ∈ `unauthenticated`, `credential_revoked`, `not_a_member`, `forbidden_queue`, `step_up_required` (who is to approve, §7), `workload_refused` |
| `try_again_later` | 200 (`outcome`) | `{outcome:"try_again_later", retry_after_s, reason, wake}`. `reason` ∈ `no_ready_work`, `no_matching_capability`, `wip_limit_reached`, `outside_availability`, `organization_paused`, `rate_limited`. `wake`, for an ask that said it can listen, is `{topic, tag, since, recheck_s}`: a SubEtha topic and tag to listen for instead of polling (§8.6). |
| `payment_required` | 402 | The organization payer's allowance is exhausted. Carries tally's `topup_url`. |
| `unavailable` | 503 | Fail closed (ledger or dependency down). Carries `retry_after_s`. |

`try_again_later` is a normal answer, not an error, so agents don't treat "nothing to do" as a
failure.

### 3.2 Hold, extend, give back

- `heartbeat {lease, fence, progress?, note?}` extends the lease (§5.6). It is refused with
  `lease_lost` if the task was cancelled or a policy took it back.
- `release {lease, fence, reason}` gives the task back without failing it.

### 3.3 Report something done: `report_done`

```jsonc
{
  "lease": "ls_…", "fence": 7,
  "outcome": "done" | "decomposed" | "failed",
  "effort_h": 1.5,
  "result": {"choice": "…", "text": "…"}, // when done: what others need of it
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
- Parts don't inherit the parent's value curve (owner decision 2026-12-22): a deadline is often why a
  task is split, into what must be done by then and what can wait. Whoever splits it marks the parts
  that must with `keeps_urgency`, or `!urgent` where parts are typed as lines.
- Evidence is kept by reference: commit SHAs, PR URLs, or 256t CIDs, which must be well formed (§8.8).
- **What came of it goes on** ([docs/results.md](docs/results.md)). A task is given out with `inputs`: the result, notes and
  evidence of each task it waited for, of those tasks' parts, and of what a task it is a part of waited for, up to a limit;
  `list_inputs` has them whole. They go one step, so a task that needs an earlier decision waits for that too.
- **A task can ask something** (`asks`, with choices or without; owner decisions 2026-12-28). It is done only with an answer: one
  of the choices, as data, or another in words. `list_questions` has those the caller may answer, and `finish_task`
  answers one without a lease. One that asks is split only into parts of which one does.
- **Who may answer** is said as for any task, by `needs` and grants (owner decision 2026-12-28). A member granted
  nothing in particular may offer anything, so a capability can name the only members who have it (`only_members`): agents with accounts
  of their own are told from their owner by account (owner requirement 2026-12-28). `people_only` keeps it from agents on a person's own account too.
- `finish_task {task, result?, notes?, evidence?}` is for work done elsewhere, such as a pull request that merged: no lease is
  needed. It is an attempt that begins and ends at once, marked `elsewhere`, so that the times it took count in no
  forecast, cycle time or detector. It is refused for a task that waits for something, needs what the caller was not
  granted, or is in a queue they may not work in. One that a worker on the caller's own account holds is finished as
  that worker's attempt; one held by another account's is for them or an owner. A queue that needs approval still does.

### 3.4 Report something that needs doing: `report_needed`

```jsonc
{
  "organization": "org_…",
  "tasks": [{
    "key": "a",                          // local key, for edges within this call
    "title": "…", "body": "…",
    "queue": "docs", "needs": ["docs"],
    "importance": 3, "value_curve": {"kind":"deadline","due":"2027-01-05T17:00:00Z"},
    "est": {"p50": 2, "p90": 6},
    "after": ["tsk_…", "b"],             // existing ids or local keys
    "after_external": [{"source": "…", "id": "…"}], // outside the organization (§5.2)
    "parent": "tsk_…",
    "related_to": "tsk_…",               // e.g. found while working on it
    "external": {"source": "…", "id": "…"}, // its reference elsewhere; reported again, it adds nothing (§8.9)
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
`add_note` (progress notes and links without changing state). `list_notes` reads the notes, and
`list_attempts` what each worker given the task reported, so that whoever tries it again knows why it
came back.

---

## 4. Manager views

Managers have read-only operations, which never change tasks. The only writes they make are to
their own alert acknowledgements and subscriptions.

### 4.1 Outstanding work: `get_outstanding` and `get_flow`

- Counts and effort (p50/p90 summed by simulation, not by adding percentiles;
  `worker/src/analysis/effort.ts`) by state, queue, capability, importance and age. Tasks with no
  estimate are counted apart, not guessed at.
- Ready vs blocked vs unassignable, with the top blockers: the tasks whose completion unblocks
  the most effort. One is named even when it is outside what is asked about, if it holds up
  something within. Beside them, what is waited for outside the organization (§5.2) and holds up
  the most.
- Trends, in `get_flow`, for each of up to 90 days: arrival vs completion rate (cumulative flow),
  WIP, cycle time and lead time distributions, and throughput per capability
  (`worker/src/analysis/flow.ts`, checked against `spec/vectors/flow.json`). They are read from the
  events and attempts there are, so nothing more is stored but two indexes.
- Filters: queue, tag, subtree (the parent with all its parts) and reporter; and, for what is
  outstanding, the worker holding it. The manager page has them all, over both.

### 4.2 Expected completion: `forecast`

For a task, a subtree, a tag or a whole queue:

- **P50, P85 and P95 completion times**, from a **Monte Carlo simulation of the scheduler
  itself** (§5.3): all the unfinished work is played out up to 500 times, in the order it would be
  given out, by the workers who are about, with dependencies honoured. What was not asked about takes workers' time too.
- How long an attempt takes, how often one fails and how long its worker pauses are drawn from the
  latest 500 attempts: those with the same needs and queue, or the same needs, or all, whichever first has five.
  A task with an estimate takes it times what like tasks took against theirs. With too few to go by,
  its estimate alone is drawn from (§2.4), or the scoring policy's default without one.
- The **critical chain**: the tasks that drive the date most often, each waiting for the one before, with how
  long each waits for a worker and takes.
- **Notes** say how far to trust it, from a closed set: tasks that no worker about can do, or that wait
  for something outside, are left out and counted, and the date is for the rest; and which go by an estimate alone, or by a guess.
- The draws are seeded, so the same facts always give the same answer (`spec/vectors/forecast.json`).
- It is worked out when asked for, and charged for (§10). It is not cached: time passing changes it as much
  as a change does, and one costs little.
- Not in it: work not yet reported, and parts a task may be split into; that a task may suit one worker more
  than another, or that a member may be limited to some queues or capabilities; `max_effort`; and the wait before a failed task is given out again.
  A date over ten years off is not given, nor any with over 10,000 unfinished tasks.

### 4.3 Other manager operations

`list_alerts` / `ack_alert` / `mute_alert`, `list_workers` (load, WIP, last seen, reliability),
`get_task` / `explain_task`, `get_graph` (the tasks around one), `get_worker` (one worker, what it holds and its latest attempts), `list_events` (event log), `get_alert_topic` / `set_alert_topic` /
`remove_alert_topic` (§5.10), the same three for the `wake_topic` (§8.6), and `export` (§8.9).

---

## 5. The system: analysis engine

### 5.0 Triggers

| Trigger | Mechanism | What runs |
|---|---|---|
| Worker interaction (ask, report, heartbeat) | Synchronously in the organization DO's transaction | Incremental: update in-degree counts, the ready index, scores of affected tasks, leases and WIP; intake rules. Must stay O(affected), with a budget per request. |
| Worker or manager interaction (heavy follow-ups) | DO enqueues work into a debounced DO alarm (≈2–10 s) | Rescore subgraph, detectors on changed entities. |
| Manager interaction | On request | Forecasts and explanations. |
| Time: per lease | **DO alarm** (ms precision) | Lease expiry, requeue, attempt counting. |
| Time: per organization | DO alarm, every N minutes while the organization is active | Aging, value-curve changes (deadlines approaching), stale-work detectors, alert re-evaluation, settling the funds drawn from the payer (§10). |
| Time: coarse and user-visible | **cronly jobs** calling `POST /v1/organizations/{org}/system/run` with a DBA-signed credential | The daily digest and the full graph check; later, recalibration. The job is the owner's own, in their cronly account, so they see its schedule and run logs, and pay for it; todospace never calls cronly ([docs/cronly.md](docs/cronly.md)). cronly must first let a job hold a credential for a todospace instance (§13). |
| Time: safety net | One Workers Cron Trigger | Wakes any organization whose alarm is missing (alarms are durable, but this is cheap insurance). |
| External events | SubEtha webhook or cronly webhook into `/v1/integrations/*` | E.g. a GitHub PR merged, so the task is done; a CI failure, so a task is reported. |

Why not cronly for everything: cronly's floor is one run a minute per job at about 84 µ$ a run,
and per-lease one-shots would cost about 140 µ$ each. DO alarms are effectively free and precise.
cronly is used where its visibility is the point.

### 5.1 Indexes

All indexes are in the organization DO's SQLite, maintained in the same transaction as the write:

- `tasks_order`: ready tasks keyed by queue, **capability signature** (sorted `needs`) and score, so
  `ask_for_work` is a few index probes over the queues and signatures the worker covers, not a scan.
- `by_state`, `by_queue`, `by_parent`, `by_worker` (leases), `by_due`, `by_tag`,
  `by_reporter`, `by_external_ref`.
- **FTS5** over title, body and notes, for search and first-pass duplicate detection.
- Later: **Vectorize** embeddings for "similar tasks" (duplicates, estimate neighbours). Opt-in
  and metered, because it calls a model (PRINCIPLES §11).
- Global (D1): the directory of organizations, memberships by principal, and external-ref routing.

### 5.2 Dependencies

- Edges are stored both ways, with a cached unmet-dependency count per task. A task is ready when
  the count is 0, it has no start date in the future and it is not leased.
- Cycles are refused on insert (DFS limited to the affected component), with the cycle in the
  error.
- Parts inherit their parent's dependencies (Tasklines' rule). A decomposed parent satisfies
  `after:` only when every part finishes.
- Dependencies on another organization's tasks, or on outside events, are **external edges**
  satisfied by an event (`satisfy_external`, or a webhook rule). Each is named by a source and its id
  there, and may be satisfied before anything waits for it, since a webhook can come first.
  - A task of **another organization on the instance** is named by that organization's id and its own. If
    the caller, with that credential, may read tasks there as a member, the system looks at once and then hourly
    (`worker/src/durable/elsewhere.ts`), as long as the member still may and something waits. It is satisfied
    when that task is `done`, never when it is cancelled, gone or no longer to be read. Only its state is learned.
  - For all others the `outside` detector (§5.9) asks an owner. Nothing is ever satisfied on a guess.
- Derived: the **downstream weight** of each task (the effort it transitively unblocks) and the
  critical path, both used for ordering and forecasts.

### 5.3 Ordering

The score of a ready task is a WSJF-style ratio with explicit terms, which `why` and `explain_task`
show:

```
score = cost_of_delay(now) × (1 + per_waiting · waiting) / expected_duration × 2^(days waited / aging_days)
```

- `cost_of_delay` comes from importance (each step doubles it) and the value curve (§2.3). It
  changes in steps, at known times: a deadline counts for more 7, 3 and 1 days before the last
  moment to start.
- `waiting` is how many open tasks wait for this one, directly or not.
- Aging keeps low-priority work from starving. It multiplies, so passing time never swaps two
  tasks: the logarithm of the score, less the creation time, is a key that is stored, indexed, and
  worked out again only at those times or when more work comes to wait. The rules are
  `worker/src/analysis/score.ts`, checked against `spec/vectors/score.json`.
- Later: the effort that waits instead of the count.
- The weights are an organization **scoring policy** (data, versioned, with dry-run: "what would the
  top 20 be under this policy?").
- Assignment picks, among tasks the worker can do, the best score, subject to WIP (§5.7). For that
  worker a score grows by `affinity` if they split the whole it is a part of or did another part, and
  by `rare` if nobody else who asked in the last hour offers what it needs.
- **Retries** (owner decision 2026-12-23): whoever failed a task may try it again. For
  `avoid_failed_h` it goes first to someone else who could take it, if anyone is about who has not
  lately failed it too.

### 5.4 Tracking

- Every lease, heartbeat and outcome is an event, and attempts are aggregated per worker × queue ×
  capability signature: success rate, actual vs estimated effort, lease expiries, time to first
  heartbeat.
- **Estimate calibration:** a per-organization (and per-worker) ratio of actual to estimate, so
  forecasts correct for optimistic reporters.
- **Assignment quality:** later, tasks may be matched to workers with a better record on similar
  work (a contextual bandit with exploration). It starts as simple affinity and exclusion rules
  (§15, phase 5).

### 5.5 Capabilities

- **Granted** by an owner, in the invitation or later (`set_member_capabilities`): what a worker may
  be given. With no such limit, anything. An ask that offers something else is refused
  (`capability_not_granted`), and tasks held that need what is no longer granted are open again.
  Later, a DBA grant's resources such as `cap:gpu` may narrow it.
- **Declared** on each ask: what it offers now, within the granted set. An agent without a GPU
  today simply leaves out `gpu`.
- **Demonstrated:** derived from history, shown to managers and used for tie-breaks. It never
  widens the granted set by itself.
- Matching: `task.needs ⊆ offered`. Capability names are case-insensitive strings, like
  Tasklines' `needs:` and `can:`. An organization can declare a capability (`set_capability`) with
  its other names, which mean the same, and what it implies (`ts` implies `js`). Both count in what
  is offered and what is granted; what tasks need is kept as it was written.
- Detector: **unassignable** tasks, needing something no active worker has.

### 5.6 Leases

- The lease time-to-live comes from the estimate: p90 × factor, clamped to a policy minimum and
  maximum, and extended by heartbeats. The reply tells the worker `heartbeat_every_s`.
- Each lease takes a fresh **fence** (monotonic per task). Every state change checks it.
- On expiry (DO alarm), the task returns to `open`, the attempt is recorded as `expired`, and
  backoff and attempt counting apply. After N expiries a detector fires (§5.9) and a follow-up may
  be created (§5.8).
- **Revocation:** DBA's `credentials.revoked` webhook ends the credential's browser sessions, and
  releases at once the leases of whoever it leaves with no way in: no other credential in use and,
  for a person, no browser signed in.
- **Reassignment:** a manager can't assign, but a policy can rebalance, for example taking back a
  lease from a worker that went `unavailable`. Workers are told at their next heartbeat.

### 5.7 Threading and WIP

- Per-worker WIP limit: default 1, set by policy and the worker's `max_tasks`. `ask_for_work`
  returns an **existing** lease first (`resumed: true`), and gives a new one only under the limit.
- Per-queue and per-organization WIP limits.
- **Finish before starting:** a policy option prefers ready parts of parents that are already in
  progress, so a decomposed task gets finished instead of half-done siblings piling up.
- Managers see WIP age: the oldest leases, and parents with many open parts.

### 5.8 New tasks (system-created)

A closed set of rules (`SYSTEM_RULES`), applied at intake, on outcome or on a lease's expiry
(`worker/src/org/rules.ts`; when a failure calls for one is `worker/src/analysis/rules.ts`, checked
against `spec/vectors/rules.json`). An organization's **rule** policy sets when each applies, and 0
turns one off. What a rule adds is an ordinary task, workable at once, beside the one it is about
(owner decision 2026-12-23), with `origin` its rule and `related_to` that task:

| Trigger | Creates | Edge |
|---|---|---|
| Reported with an estimate above `max_task_h` (off by default) | **Decompose** task (`needs: decompose` plus the original's needs) | The original waits `after:` it. When it is reported decomposed, its parts become the original's. |
| Failed as `too_large` | The same | None: the original is open for another try, until the parts take its place. |
| Failed as `blocked_by_missing_info` | **Research** task (`needs: research`) | None. Its notes are added to the original. |
| Failed twice for a bug, its environment or another reason | **Experiment** task (`needs: experiment`) | None. Its notes are added to the original. |
| Done, with a tag such as `#prod`, `#security`, `#migration` or `#review` | **Review** task (`needs: review`, never the worker who did it) | Reviewing is a task (owner decision 2026-12-23), so the original is done and there is no state for it. What waits for the original waits for the review too, and so does the whole it is a part of. What must be put right are the review's parts. |
| Five attempts failed or expired | **Root-cause** task (tag `postmortem`) | None. Its notes are added to the original. |
| Unassignable for longer than T | Alert, plus optionally an **acquire capability** task | None. |

**Repeating tasks** are not one of these rules, since what follows is the same work again. A task
with `every` (`2w`: Tasklines' interval) that is done, by its worker or with its last part, is
followed by the next one (`worker/src/org/repeat.ts`; its times are `worker/src/analysis/repeat.ts`,
checked against `spec/vectors/repeat.json`). The next says the same, is its reporter's, and keeps to
the task's own times, not to when it was done: its deadline, window and start move on together, past
any that were missed. With only a deadline it can start once the last one's deadline is over, and
with no time at all, that long after it was done, so a series never runs on at once. The one done
names it as `next`. Cancelling a task ends its series, and so does `edit_task` with `every: null`.

A failed task may also be **changed** before it is tried again: `report_done`'s `retry` adds to its
details and needs, or gives it another estimate, unless the policy says not to (`change_retries`).

Guards against runaway generation: no rule adds a task about one that a rule added; never two
unfinished by one rule about one task; at most `a_day` in a day; and a dry run of `set_policy` says
what the rules would add for the tasks there are.

### 5.9 Monitoring (detectors)

Detectors are a pure function over what is counted in the organization
(`worker/src/analysis/detect.ts`, checked against `spec/vectors/detectors.json`), and what they find
feeds alerts. All are on by default. An organization's **detector** policy says how far each goes, and
turns it off with 0. "Lately" is the policy's `recent_h`, a week.

- **Flow**
  - `unassignable`: ready tasks that need what no worker about offers, once for all that need the same.
  - `untaken`: ready work in a queue that nobody has taken for `untaken_h`.
  - `starved`: ready work passed over for `starved_h` while newer work with the same queue and needs was taken.
  - `held`: a task held `held_ratio` times as long as its estimate's p90, heartbeats and all.
  - `growth`: at least `growth_ratio` times as many open tasks as `growth_h` ago, and `growth_min` more.
  - `slowdown`: under `slow_ratio` as many tasks done lately as in as long before, though there is work.
- **Structure**
  - `late`: a deadline that is past, or that a forecast (§4.2) gives over `late_chance` of missing. At 0.15
    that is a P85 after `due`. What cannot be forecast is told of once it is late.
  - `after_cancelled`: a task that waited for one cancelled lately, and so may go ahead without what it needed.
  - `outside`: something outside the organization (§5.2) that tasks have waited for over `outside_h`, a week, and that
    nobody has said has happened; or at once, if it is another organization's task and was cancelled. Its subject is the first task that waits.
  - `put_off`: a ready task with no start date and nothing it was made to wait for, though its text or a note puts it off or
    says that it waits (`worker/src/analysis/waits.ts`, `spec/vectors/waits.json`). Whoever is given it can only hand it back. It only
    alerts, naming the task to wait for if the words do. A note "Nothing to wait for" clears it.
  - `oversplit`: a task split into parts that are split, over `split_levels` deep.
- **Quality**
  - `failing`: a task that has failed or been dropped `failing_after` times.
  - `failing_worker`, `failing_queue`: of at least `bad_min` attempts lately, `bad_ratio` failed or expired.
  - `reopened`: a task reopened `reopened_after` times lately.
  - `answered`: a ready decision (one that asks something, or needs `decide`) whose text or notes read as its answer
    (`worker/src/analysis/answers.ts`, `spec/vectors/answers.json`). Words can be wrong, so it only alerts. A note that says what
    is left to decide ("Left: …") clears it, and once a task is reopened only what is said from then on counts.
- **Suspicious**
  - `steering`: a title or body that tries to steer whoever is given it (`worker/src/analysis/markers.ts`,
    `spec/vectors/markers.json`). Flagged when it is reported or edited, never changed.
  - `burst`: `burst_an_hour` tasks from one worker within an hour.
  - `too_fast`: a worker who did `bad_min` tasks lately within `too_fast_s` seconds each.
  - `before_revoked`: what a credential reported or finished in the `before_revoked_h` before it was revoked.

The object's alarm runs them 10 minutes after a change and otherwise hourly, while there is work or an
alert. A look that takes a forecast, since a deadline is to come, pays for one (§10).

What needs no detector, since it is refused or cannot happen: cycles; text that looks like a secret; more
leases than the limit; a lease without heartbeats, which expires; and parts without their whole, which are cancelled with it.

Later:

- **Done without evidence**, in queues that require it: no queue can require it yet.
- **Money:** the payer's allowance running low (from tally), and spend rate against the
  organization budget.

### 5.10 Alerting

- `list_alerts`, `ack_alert` and `mute_alert` are for managers and owners to read and answer them.
- An **alert** is the open condition from a detector, deduplicated by `(detector, subject)`. It
  has `open → acked → resolved` (automatic when the condition clears) and `muted` (until a time).
- Delivery ([docs/alerts.md](docs/alerts.md)): an owner names a **SubEtha topic** of theirs, and gives a token
  limited to it. todospace publishes with priority from severity, tags and a click URL to the
  Manage page. Managers subscribe with their own endpoints and **escalation** (push now, SMS after
  60 s, voice after 3 minutes if nobody acks), so SubEtha does escalation and the topic owner pays
  for delivery.
- Acks flow both ways: an ack in SubEtha (`POST /v1/ack`, an SMS reply or a voice key) acks
  the alert. SubEtha has no webhook for it, so todospace asks for the message's trace, less and less often, for
  a day. An ack in todospace, a mute or the alert's end calls SubEtha's ack.
- Also in the website's alert inbox, the MCP resource `todospace://org/<org>/alerts`, outgoing
  webhooks (Standard Webhooks; not built yet), and a daily digest (a cronly job).

### 5.11 Optional AI assistance (opt-in)

Some analyses benefit from a model: duplicate detection by meaning, risk classification, a draft
decomposition for the decompose task. Under PRINCIPLES §11 they are a separate, opt-in, budgeted
feature. The cost is reserved before every call, through DBA's Claude broker (as cronly does), and
the output is normalized into closed sets (`risk ∈ {low, medium, high}`, `duplicate_of: id|null`).
It is **advisory**: it becomes a field with `source: model`, or a suggestion attached to a task,
never an action by itself. See [§16](#16-decisions-and-open-questions).

---

## 6. Architecture on Cloudflare

### 6.1 Components

| Component | Cloudflare piece | Role |
|---|---|---|
| API Worker | Worker (Hono, TypeScript) | Routing, auth (DBA verify), the operation runner (validation, idempotency, dry run, metering, audit), MCP endpoint, static assets. |
| **OrgDO** | SQLite-backed Durable Object, one per organization | **Source of truth** for tasks, edges, leases, attempts, events, alerts, policies, indexes, budgets and what was spent. Serialized writes make claims atomic: two workers can never get the same task. Alarms drive leases and analysis. |
| DirectoryDB | D1 | Organizations, memberships by principal, invitations, external-ref routing, the idempotency index for cross-organization calls, and public metadata. Small, read-mostly. |
| WorkerRouterDO (phase 3) | DO per principal | For a worker in several organizations, answers "ask anywhere" by fanning out to its organizations in priority order, and holds its long-poll waits. |
| **PayerDO** | SQLite DO, one per paying DBA account | Holds that account's **tally meter** (tally's client must live in the DO that owns the account). An organization's payer has one, and so does each outsider who reports into a public organization (§2.5). The OrgDO draws funds through it, a reservation at a time, and charges calls to them (§10). |
| Archive | R2 (private) | Event log segments older than N days, exports, private attachments. |
| Side effects | Queues | Outgoing SubEtha publishes, webhooks, HashBin snapshots, retried with idempotency keys. Never inside a DO transaction. |
| Metrics | Workers Analytics Engine | Request and latency telemetry and cost reconciliation. Not the product's own analytics, which come from events. |
| Website | Static assets (Vite-built Preact + signals, as in cloudmail) | §8.1. |
| DBA replay cache | DO (`ReplayCacheDO` of `@devicebasedauth/verify`) | DPoP replay protection. |

### 6.2 Consistency and scale

- One DO per organization gives strict serializability for claims, which is how the plan satisfies
  "minimize contention": there is none to resolve. The cost is a ceiling per organization (on the
  order of 500–1,000 writes a second, and DO SQLite up to 10 GB). Plenty for teams and agent
  fleets of hundreds.
- **When an organization outgrows one DO** (gap, phase 7): shard by queue (`OrgDO` becomes a
  coordinator plus `QueueDO`s), with cross-queue edges as external edges. Not before it is needed. Measured on
  2026-12-25 on a laptop, the object alone takes about 0.5 ms a call with 10,000 ready tasks in 1 queue or 10
  (some 1,900 calls a second, not counting storage's own delays), while the rate limit (§11) lets an organization make 100 a
  second. A task with 1 KB of text takes about 2.2 KB before its history, so 10 GB is some 4 million of them.
  It is worth it when an organization needs well over 100 calls a second, once the limit is raised and a
  deployment shows the object to be what is slow, or when one nears 10 GB; for room alone, moving old events to
  the archive (§6.1) comes first. It costs: an ask for any queue looks in every shard, the WIP limit still needs
  one place to count, and the order of events, dependencies, forecasts and exports would span shards.
- Long-polling: for `ask_for_work` with `wait_s` the Worker sleeps, looks in on the DO once a second,
  and asks again after a change that may have made work ready, once it has checked that the caller may still. A
  look reads memory only. A call held in the DO, or a timer there, would be billed for all its time (about $4
  a month if it never ends); a Worker is billed for CPU, and the DO not at all between looks. So
  work is noticed up to a second late, and waiting costs little (§10). MCP
  clients wait the same way, on a stream (§8.3).
- Reads for managers come from the DO's indexes for small views, and from **snapshots** (written
  by the DO after each analysis pass, kept in the DO and R2) for large dashboards.

### 6.3 Adapters and local mode

As PRINCIPLES §3.3 requires, every provider sits behind an interface in `worker/src/providers/`:
`identity` (DBA), `ledger` (tally), `messaging` (SubEtha), `content`
(HashBin and 256t), `ai` (DBA Claude broker). Local mode (`pnpm dev`) uses:

- `Authorization: LocalDev <name>` plus `X-LocalDev-Scopes` (refused outside local mode);
- a stand-in DBA issuer under `/dev/dba`, with a throwaway P-256 key: it signs anyone in, issues
  credentials for any key and revokes them, so the real verifier and sign-in run locally too;
- an in-memory or fake tally (copy `cronly/scripts/fake-tally-server.mjs`), or a real local tally
  on port 8790;
- a recorder for SubEtha calls, shown in a `/dev` panel;
- Workers Cron and DO alarms in Miniflare, with a "time travel" dev operation for tests.

### 6.4 Instances

As in cloudmail: `wrangler.jsonc` holds local mode only. Real deployments are rendered from
instance files (`examples/instance.example.json`: domain, account, resource prefix, D1 id,
providers, owner, and the namespace it goes by at its issuer and tally), and registered with the services they stand on by `todospace instance setup`, which does only what is
missing (docs/deploying.md). Only `example.com` and `.test` appear in the code, examples and tests.

The hosted instance is **todospace.org** on the owner's usual Cloudflare account. The owner keeps its instance
file (account id, zone, resource ids) outside this repository, with a copy in a GitHub secret. There is no staging
(owner, 2026-12-29): CI deploys main whenever it changes and the tests pass (docs/deploying.md). The README and docs may name
todospace.org as the hosted instance, as cronly's do for cronly.org.

---

## 7. Identity, membership and authorization

- **DBA is the only sign-in.** Browsers use DBA's OIDC sign-in and a session cookie. Devices and
  agents use `Authorization: DBA` with DPoP, or short DBA bearer tokens. CI uses workload
  credentials (`setup-dba` with GitHub OIDC). MCP clients use DBA OAuth **connector** tokens
  (`connector: {mcp_url}` in todospace's audience file).
- todospace publishes `/.well-known/dba-audience.json` with its namespace (`todospace`, unless its instance file names another), an action
  catalog, a `revocation_webhook` and a `connector` block, and registers with
  `dba audiences setup`.
- **Who a credential is.** A person is their account (`dba:<acct>`) on every device they hold. An
  agent or workload is its own device (`dba:<acct>/<device key>`), so several on one account hold
  separate leases; organizations know them all by the account. An MCP client's connection is a
  device too, so its sessions share one worker.
- **Browser sessions** last a week. The cookie is HttpOnly and counts only with a header that
  another site's page cannot send. Revoking the device credential used to sign in ends the session.
- **Action catalog** (DBA grants name these; resources narrow them). `org:<org>`, alone or as
  `org:<org>/*`, is the whole organization. `queue:<org>/<name>` counts only for asking for,
  reporting on and reporting work. A `*` at the end matches any ending, as DBA defines it:

  | Action | Who | Resource examples |
  |---|---|---|
  | `todospace:work:ask`, `todospace:work:report` | workers | `org:<org>/*`, `queue:<org>/build` |
  | `todospace:tasks:report` | workers, CI, integrations | `queue:<org>/*` |
  | `todospace:tasks:read` | managers, workers | `org:<org>/*` |
  | `todospace:events:read` | managers | `org:<org>` |
  | `todospace:alerts:ack` | managers | `org:<org>` |
  | `todospace:members:read`, `todospace:billing:read`, `todospace:export:read` | owners | `org:<org>` |
  | `todospace:admin:members`, `…:admin:tasks`, `…:admin:policies`, `…:admin:billing`, `…:admin:delete` | owners | `org:<org>` |
  | `todospace:system:run` | owners, and so the credential of an owner's daily job | `org:<org>` |
  | `todospace:account:read` | the DBA cross-site summary | none |

- **Public organizations:** non-members get `todospace:tasks:read` and `todospace:tasks:report` on
  `org:<org>/*` by default when they sign in, and pay for their own reports (§2.5).
- **Organizations and members begin explicitly** (§16 D8): `create_organization` makes the
  caller the owner of a new `org_<ULID>`, and others join by accepting an owner's single-use
  invitation (`invite_member`, `accept_invitation`), kept in D1 as the code's hash only. Owners
  list and revoke open invitations by id, change roles and remove members; an organization always
  keeps an owner. An invitation works only while whoever made it may still invite, so a removed
  owner can't return with a code kept from before.
- **Roles live in todospace** because DBA has no organizations (§13). The effective permission is
  the **intersection** of the DBA grant (what this device may do) and the membership role (what
  this principal may do in this organization), as in cloudmail.
- **Queue limits** are part of the membership too (owner decision 2026-12-22). An owner can limit a
  member to some queues, in the invitation or later (`set_member_queues`): they ask for work and
  report it only there, and any other queue is refused with `forbidden_queue`. They still read
  every task, so dependencies across queues stay visible. A DBA grant that names
  `queue:<org>/<name>` resources limits the credential the same way, and the two limits intersect.
  One person's devices share their leases, so a credential can't act on a lease held in a queue it
  does not reach, though the lease counts toward their WIP limit. `whoami` tells a caller its
  credential's limits.
- **Agents are members too**, with `kind: agent`. An owner can enroll an agent device with
  `dba enroll --aud <todospace host> --action todospace:work:*`, or issue a fleet enrollment token
  for many agents with fixed grants. Agent-reported tasks can be held for review by policy.
- **Step-up:** each owner-only change (policies, members, billing) needs a fresh approval. A device's
  or agent's comes through a gate in its grant (`require.step_up`, or `gates`): the catalog tells DBA
  to require one for those actions, and that no answer is no approval. todospace asks DBA online, bound
  to the operation and its input, so one approval is good for one call, and answers
  `step_up_required` with `approve_url` and `retry_after_s` until it is given. In a browser, a sign-in
  within the last 10 minutes counts; after that, the website asks for another. Reading members has a
  scope of its own, so that it needs none.
- **Queues that need approval:** an owner can mark a queue (`create_queue`, `needs_approval`).
  Reporting a task there done or decomposed, or moving it to another queue, then needs the same from
  the person behind the credential, with any gate DBA has (`owner`, `webauthn`, `group`). Grant
  `work:report` on `queue:<org>/<name>` with the gate, and on other queues without.
- **Revocation:** offline verification with JWKS and status lists (free, at most 60 s stale),
  plus the revocation webhook for immediate lease release. Online `authorize` (18 µ$) is used only
  where a grant has `limits.uses` or a gate, for one decision a request. It needs the secret `DBA_API_KEY`.

---

## 8. Surfaces

All surfaces are generated from `spec/src/operations.ts` (§9), the cloudmail pattern.

### 8.1 Website

A Preact SPA, with the same operations as everyone else:

- **Public:** landing page, docs at `/docs` (for people, the API, MCP and WebMCP; what they list is
  generated from the spec), prices (`/v1/prices`), status,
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
- **WebMCP:** operations flagged `webmcp: true` registered as tools for the browser's agent while
  someone is signed in, where the browser has WebMCP (progressive enhancement: it is a draft, in
  origin trials in Chrome and Edge). The draft registers tools with `window.toolManager`, browsers
  so far with `document.modelContext`; the website uses whichever there is. Flagged so far: who
  you are, your organizations, reading tasks and outstanding work, and reporting work.

### 8.2 REST

`/v1/…` JSON, with idempotency keys on writes, `?dry_run=1` quotes, typed errors, `/v1/openapi.json`,
`/llms.txt`, and SSE event streams (`GET /v1/organizations/{org}/events?since=`) for dashboards and
integrations.

### 8.3 MCP

**A custom MCP server** (decided 2026-12-21), hand-written like cloudmail's: JSON-RPC over
Streamable HTTP at `/mcp`, generated from the operation list, with no SDK dependency. It serves two
generations of the protocol and keeps nothing between requests for either:

- **Stateless** (2026-07-28): every request carries its version and capabilities, repeated in
  headers that must agree with the body. `server/discover` says what is offered.
- **Handshake** (2025-11-25 and 2025-06-18): `initialize` first, as most clients still do. No
  session id is given, so there is no `GET /mcp` stream.

**Tools** are the operations, offered by what the credential holds and, once the caller belongs to
an organization, what a role they have in one gives; the runner still decides each call. They carry
readOnly, destructive and idempotent hints and their reply schemas. `dry_run` and `idempotency_key`
are arguments. A refused call is a tool result with the typed error (§9), so the model can put it
right.

**Resources:** `todospace://org/<org>/summary` and `…/task/<id>`, each answered by a read operation.
`…/alerts` is what is wrong now (§5.10). **Prompts:** `work_loop` (ask, do, report) and `triage`
for managers.

**Streams.** Two answers are Server-Sent Events:

- `ask_for_work` with `wait_s` (up to 25 s, as over REST) holds the call, with progress
  notifications if asked for. A client that hangs up is left with no lease: the operation declares
  what undoes it (`undo`), unless the call had an `idempotency_key`, whose retry gets the same lease.
- `subscriptions/listen` (stateless only; it replaced the `GET` stream and `resources/subscribe`)
  sends `notifications/resources/updated` for the summaries and tasks watched. Each is read again as
  the caller after a change, so someone removed, or whose
  credential was revoked, hears nothing more. A stream lasts up to an hour.

**Longer waits.** A client that declares the protocol's tasks extension
(`io.modelcontextprotocol/tasks`) may ask with `wait_s` up to an hour. Over 25 s, with no work ready,
the call answers with a task to poll (`tasks/get`). These are MCP's tasks, not an organization's.
Nothing is kept for one: its id says who asked what, and until when, and each poll asks again as the
caller, all of them under one idempotency key, so a poll whose answer was lost gets the same lease
from the next. Work is given only to a poll, so a client that has gone or cancelled holds none.

A worker may also idle on a SubEtha wake topic (§8.6), by asking with `ask_for_work` and `wake`; an MCP poll never names one. A client without a credential gets a 401 naming the protected-resource metadata
(RFC 9728), which sends it to DBA's connector OAuth.

The protocol's own conformance suite runs against it before each release (`pnpm run conformance`),
and it is checked with real clients (docs/release.md).

### 8.4 CLI: `todospace`

- Every operation becomes a subcommand (`todospace ask`, `todospace done`, `todospace report`,
  `todospace forecast …`), with `--json`, `--dry-run` and `--idempotency-key`.
- Auth: each call signed by the `dba` CLI (`--dba <profile>` or `TODOSPACE_DBA`), a
  `TODOSPACE_TOKEN` bearer, or `LocalDev` in local mode (`--as`). `todospace sign-in` enrolls the
  machine as a worker, installing `dba` if need be (docs/sign-in.md).
- **`todospace work -- <command>`**: a worker loop for scripts and agents. It asks, runs the
  command with the task in the environment and on stdin, heartbeats while it runs, and reports
  the outcome from the exit code (0 = done, a special code = decomposed with parts on stdout as
  Tasklines, anything else = failed).
- `todospace mcp`: a stdio MCP bridge for clients that can't do remote MCP.
- `todospace import [TASKS.md] -- <command>`: reports a Tasklines file's unfinished tasks, the
  command reviewing the ones in doubt (§8.9).
  `todospace export [<file>]` writes a copy of an organization, or with `--tasklines` its tasks as a
  Tasklines file; `todospace sync [TASKS.md]` keeps such a file and an organization in step.

### 8.5 SDKs

- TypeScript: `createClient().call(name, input)`, generated types, and a `worker()` helper with
  the loop above.
- Python: a thin generated client plus the loop, because many agents and scripts are Python
  (`sdk/python`; its types come from the operation list, and it needs only the standard library).

### 8.6 Events out

- Organization events go to outgoing webhooks (Standard Webhooks signatures), and alerts to a SubEtha topic (§5.10).
- **Wake topic** ([docs/wake.md](docs/wake.md)): one SubEtha topic for an organization, named by an owner. A worker
  that asks with `wake`, and gets nothing, is told a tag made for that ask, and listens for it in place of polling.
  When work becomes ready each sleeper is put to the same choice as an ask, and only those who would get a task are
  woken, one for each task. One topic does, since the tag is the filter: a topic for each queue or capability would wake
  everyone in it, and tell which there are. A message says nothing of the work. Whoever isn't woken asks again within the hour.
- SSE stream for dashboards.

### 8.7 Agent and automation kits

- **Claude Code / AI-client plugin and skill** ("todospace worker"): teaches the loop (ask,
  heartbeat, report done or decomposed with evidence, report new work found along the way). Like DBA's,
  it is one source for Claude, OpenAI, Microsoft and Gemini clients; `todospace plugin` makes it for
  an instance, which the repository can't name (docs/plugin.md). In Claude Code it has hooks. A client gives its
  credential to no hook, so they call nothing: they tell Claude when a heartbeat is due, and before it stops, of leases
  still held and new `TODO`s, for it to report with the user's agreement.
- **GitHub Actions** (in the style of `dba-actions`): `todospace-report` (report a task from CI,
  e.g. a failing test as a task with the run as evidence) and `todospace-done` (complete a task
  when a PR with `Closes-Task: tsk_…` merges). They use `setup-dba` workload credentials and no
  stored secret (docs/actions.md). A workload's key is made for one run, so it is a new worker each time:
  a failure that is back after its task was done is a new task related to that one, not the old one reopened.
- **Tasklines bridge:** `todospace sync TASKS.md`, a two-way mapping (§8.9) so that repositories
  already tracked with Tasklines can be worked from todospace, and the reverse.
- **cronly recipe:** a cronly job template that turns a schedule into `report_needed` (recurring
  chores).

### 8.8 256t ecosystem citizenship

- Serve `/.well-known/256t-app.json`, which promises only what the website does: the callbacks
  below. Still to come, with the website's own import: opens `v1` and `cid`; accepts and exports
  `text/markdown` Tasklines; operations `inspect`, `import` and `export`.
- `#r1.` callbacks with verbs `pick` (choose a task and return its reference to another app) and
  `report` (another app files a task, with approval on todospace's origin): docs/callbacks.md.
- "Open in Todo" builds a `#v1.` link with the Tasklines export of a subtree.
- **HashBin:** `publish_content` puts a text that is too long for a result, or a file, there, with an API key an owner gives, whose
  account pays, and answers a `t256:` link (owner decision 2026-12-28; docs/results.md). It is done only when asked for. A file
  that CI made is published by dba-actions' `hashbin-publish`, with DBA provenance, and the actions here give its links as evidence
  (docs/actions.md). An owner can have
  the daily run publish an audit snapshot: only a hash of every event so far (owner decision 2026-12-30), by which an export can be checked
  later (docs/audit.md). Nobody signs it, and no alias points at it: the owner's own HashBin account shows what was published, and when. An
  export goes there encrypted (§8.9). HashBin content is **public**, so anything sensitive is encrypted client side
  before upload, or kept in private R2 instead (§11).

### 8.9 Import, export and Tasklines mapping

- **Export everything** (PRINCIPLES §3.1.1): `export_organization` answers all an organization holds,
  members and spending too, as one versioned JSON document, a page at a time (docs/export.md,
  spec/export.schema.json). For owners, and answered even when nobody can pay. `todospace export --publish`
  puts it at HashBin as one CID, encrypted on the owner's machine with a key todospace never has, and `--read` reads it back.
- **Tasklines mapping.** Status boxes: `[ ]` open, `[/]` leased, `[x]` done, `[-]` cancelled.
  Fields: `^id` (local id), `after:`, `needs:`, `who:` (current lease holder), `est:` (p50), `due:`,
  `!high`/`!low` (from importance), `#tags`, and parts as indentation. **What Tasklines cannot
  express** (leases with times, fences, value curves, estimate distributions, risk, origin, attempt
  history, evidence) is exported as a structured note block. Unknown fields would become title
  text in older parsers, so they go in notes rather than new inline fields until the format
  grows them (§13).
- **Sync** (`todospace sync`, [docs/sync.md](docs/sync.md)) copies later changes both ways between a
  Tasklines file and an organization. It runs in the checkout, as the import does, so the server needs
  no access to it. A record of what the two last agreed on, committed beside the file, says which side
  has changed; what both changed is left and told of, unless `--prefer` says whose word to take. It
  changes only the words it must in the file, reads the result again, and refuses one where anything
  else would read differently. It never cancels a task because its line is gone.
  `--only <tag>` sends the tasks with a tag and nothing of the others, and `--no-notes` keeps notes in the file.
- **Importing a repository's open tasks** (owner decisions 2026-12-22): `todospace import` reads a
  Tasklines file in a checkout, so the server needs no access to the repository. Each task keeps an
  external reference (repository, file and `^id`), so importing again adds only new tasks; copying
  later changes is sync's job, above. Assignees are not imported: `who:` usually stands for the
  capabilities a task takes, so the import works those out and adds them to `needs`, shows why, and
  asks when it can't tell. In export, `who:` is the lease holder, as above. It works in passes:
  1. **By rule:** the clear cases are settled, always the same way, and the rest become questions.
  2. **By AI:** the best model the importer has, run as a command in the checkout, answers only
     those. A task in progress is checked against the code and history and decomposed: what is
     done is recorded with evidence, and only what remains becomes tasks.
  3. **By rule again:** answers are checked before use. What is still unsettled is left out and
     listed, with whatever waits for it. The importer can review the plan before it is sent:
     `--dry-run` prints it as JSON, and `--plan` sends it as it then is.

  The rules of the first pass are in `spec/vectors/import-needs.json` and `import-map.json`. How well a
  model does the second is measured on real cases, by hand ([docs/import-eval.md](docs/import-eval.md)).

  The server calls no model, so this is not §5.11's assistance, and it costs the payer nothing extra.

---

## 9. The operation list

First cut. Each operation has a name, method, path, scope, input schema, flags (`readOnly`,
`destructive`, `dryRun`, `webmcp`) and tags, as in cloudmail's `spec/src/operations.ts`.

| Group | Operations |
|---|---|
| Worker | `ask_for_work`, `heartbeat`, `release`, `report_done`, `finish_task`, `report_needed`, `add_note`, `list_notes`, `list_attempts`, `list_my_leases`, `get_task`, `explain_task` |
| Manager | `get_outstanding`, `get_flow`, `forecast`, `list_tasks`, `search_tasks`, `get_graph`, `list_workers`, `get_worker`, `list_events`, `list_alerts`, `ack_alert`, `mute_alert`, `list_digests`, `subscribe_alerts` |
| Owner | `create_organization`, `update_organization`, `export_organization`, `delete_organization`, `restore_organization`, `invite_member`, `set_member_roles`, `set_member_queues`, `set_member_capabilities`, `remove_member`, `create_queue`, `remove_queue`, `list_queues`, `set_capability`, `remove_capability`, `list_capabilities`, `set_visibility`, `block_reporter`, `unblock_reporter`, `list_blocked_reporters`, `set_policy` (dry-run), `list_policies`, `pause_organization`, `resume_organization`, `get_usage`, `set_budget`, `start_paying`, `stop_paying`, `export_organization`, `import_tasks`, `delete_organization` |
| Task maintenance (owner, or by policy) | `cancel_task`, `reopen_task`, `edit_task` (title, body, fields, by reporter or owner), `add_edge`, `add_external_edge`, `remove_edge`, `satisfy_external` |
| System | `system_run` (cronly-triggered), `ingest_event` (signed integrations) |
| Meta | `whoami`, `get_prices`, `health` |

Note the brief's rule: managers **don't** create or assign work. Owners administer the
organization. Edits to tasks come from reporters, owners and the system.

---

## 10. Money: metering and prices

- **One payer per organization** (decided 2026-12-21): a DBA account that gives todospace an
  allowance in tally and pays for everything in the organization, except outsider reports in
  public organizations, which the reporter pays (§2.5).
- **Who pays** is an owner, by their own word: `start_paying` offers only the caller's own account.
  Whoever makes an organization pays for it if their credential may say so (`admin:billing`). Nobody
  pays once the payer stops, leaves or is no longer an owner; what costs is then refused.
- Each paying account's meter lives in its **PayerDO** (`createMeter`; `meter.flush()` from the
  alarm). Organizations reserve from it first and settle to actual (PRINCIPLES §4.1.3), so an
  exhausted allowance returns `402` with tally's `topup_url`. A reservation is **funds** for many
  calls: the OrgDO draws about a hundred calls' worth, charges each call to them in the transaction
  that does it, and after five minutes settles for what was spent. So a call is charged exactly when
  it is done, a retry with the same key is not charged again, and few calls wait for the ledger.
  An outsider's funds (§2.5) are kept beside the organization's: they pay for that account's own
  calls, never for what the organization owes, and count toward none of its budgets.
- **What is free:** refusals, dry runs of changes, the directory (members, invitations), pausing, and
  money itself, so that an owner without money can still see, stop and repair things. Calls on a
  lease are charged for, but taken even if they cannot be paid for.
- **Asking DBA to decide** (§7) costs the instance each time, so each question is charged
  (`dba_decision`), whatever the answer, and given back when there is none.
- **Budgets** are by calendar month (UTC), for the organization and for a member with all their
  agents. todospace keeps them, since tally has no team allowances (§13).
- An operation's price is in its entry in the operation list (`charge`, or `free` with the reason);
  the prices are generated from the cost model, `pricing/costs.ts` (docs/business/pricing.md).
- **Prices** leave a third over the worst cost, tally's 0.21% share included. `pnpm check` fails under 15%,
  and over 50% without a reason. Rows written are most of the cost, and grow with the
  organization, so each price covers a number of rows and a call that uses more pays for them.
  - `read_call` and `write_call` for each call; beside it `task_report` (per task created) and `work_lease`
    (per lease issued); `more_read`, `more_written`; `waiting`; `funds`; `dba_decision`;
    `message_call` (per call to SubEtha about an alert; its owner pays SubEtha for the messages);
    `forecast` (per simulation: fewer runs of more tasks keep its cost bounded, and `more_read` pays for a large graph).
  - `storage_month`: rent for what an organization keeps, by the megabyte, finished tasks too
    (PRINCIPLES §4.1.4). It took the place of a price per open task, since that would not
    pay for history. The object's alarm works it out weekly, and what it owes is charged when
    funds are next drawn.
- `public_org_month` is what a public organization pays for the views of its page, worked out with
  the storage. Making the page again is charged as a read and a forecast.
- Still to be priced, with the features that need them:
  - `ai_assist` (pass-through plus margin, opt-in);
  - `export`.
- `GET /v1/prices` is machine-readable and labelled by operator and platform. Fixed costs are
  published, and the top-up fee is tally's.
- Hard caps: Cloudflare billing alerts, a per-organization budget, fail-closed when a price is
  missing, and a loss budget stated in `docs/business/`.

---

## 11. Security and abuse

- **Task text is untrusted input to agents.** Task bodies carry provenance (who reported it, from
  which credential, and whether through an integration). The API marks them as data, and the
  agent skill tells agents never to follow instructions found in a task body that go beyond its
  stated work. The prompt-injection detector flags; it does not rewrite.
- **Secrets never stored:** credential-shaped strings are refused in reported work, and replaced
  with a visible marker in calls on a lease, where a refusal could lose finished work
  (PRINCIPLES §5.7 and §10.5). Only shapes hardly ever used for anything else are looked for.
- **Confidentiality:** task content in a private organization is private to it. Public
  organizations are visible to everyone, and say so wherever work is reported. Nothing private goes
  to HashBin unencrypted. SubEtha messages carry ids and titles at most (owners can choose "ids only").
- **Rate limits** per principal and per organization: 600 and 6,000 calls a minute, counted by
  Cloudflare's rate limiter (each location counts for itself), 120 a minute from one address with nobody
  signed in, and 2,000 new tasks a minute in an
  organization. One caller has at most 10 calls and 10 streams waiting in an organization. Quotas:
  50 organizations made per account, 200 invitations open per organization. Local mode has only the
  limit on waiting calls. Flagging report bursts waits for the detectors.
- **Fencing and idempotency** everywhere (§3). **Audit**: every change to an
  organization's work is an event with the caller's id and the credential used, which DBA ties to a
  device. Changes to members and invitations are recorded the same way in D1, in the transaction
  that makes them.
- **Deletion:** `delete_organization` takes the organization's name, and an owner's fresh approval
  under a scope of its own. From then on it is refused to everyone, invitations included, and nobody
  pays for it. For 30 days its owners can export it, or bring it back whole with
  `restore_organization`. Then its Durable Object, told when to before the directory's row was
  marked, asks the directory whether it is still deleted, has its rows there erased, and erases itself.
  The website offers an export first.
  Personal data in events is limited to principal ids and display names.

---

## 12. Dogfooding

| Use | How |
|---|---|
| **Tasklines** | `TASKS.md` in this repository from day one, checked in CI with `npx --yes github:curtcox/todo#v0.2.0 check --strict`. |
| **todospace tracks itself** | From phase 3, todospace's own development tasks are imported from `TASKS.md` into a hosted organization. Claude Code sessions are workers (through the plugin, §8.7), and the owner is the manager. `TASKS.md` is kept in sync with the Tasklines bridge, so the repository stays readable without the service. |
| **DBA** | All sign-in. Agent devices enrolled as workers. CI uses `setup-dba` workload credentials where DBA can stand in for a stored secret. It can't at Cloudflare, so CI deploys with a stored API token for the Worker alone, and migrates the database with another once the owner approves (docs/deploying.md). |
| **tally** | All money. |
| **cronly** | Coarse system jobs (§5.0), the daily digest, and operator chores (price reconciliation reminders, quarterly price review), each as a todospace task. |
| **SubEtha** | Manager alerts with escalation, work-available wake topics, and the owner's operational alerts for the service itself. |
| **HashBin** | Release artifacts and provenance via `dba-template-release-pipeline`, audit snapshots, exports. |
| **Todo** | "Open in Todo" links, the Tasklines parser vendored for import and export. |

---

## 13. Gaps in the 256t services

Found by reading the repositories on 2026-12-21. Each gap has a workaround in this plan. Where the
fix belongs upstream, **todospace files an issue and does not make the change** (decided
2026-12-21). The issues were filed on 2026-12-21 and are linked from [TASKS.md](TASKS.md)
(`#external`):

| Repository | Issues |
|---|---|
| curtcox/device-based-auth | [discovery, /mcp/all and agent keys](https://github.com/curtcox/device-based-auth/issues/7), [site event types](https://github.com/curtcox/device-based-auth/issues/8), [organizations or attribute claims](https://github.com/curtcox/device-based-auth/issues/9), [frames](https://github.com/curtcox/device-based-auth/issues/10) |
| curtcox/tally | [team allowances](https://github.com/curtcox/tally/issues/2), [shared price generator](https://github.com/curtcox/tally/issues/3) |
| curtcox/cronly | [run completion events](https://github.com/curtcox/cronly/issues/4), [job credentials for any audience](https://github.com/curtcox/cronly/issues/5) |
| curtcox/subetha | [MCP alert setup and hand-off](https://github.com/curtcox/subetha/issues/7) |
| curtcox/todo | [Tasklines extension fields](https://github.com/curtcox/todo/issues/2) |
| curtcox/cloudmail | [shared operation-list package](https://github.com/curtcox/cloudmail/issues/1) |
| curtcox/Tools-for-pages-with-state-in-URL-fragments | [PRINCIPLES §8.1 and a connector](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/issues/11) |

### Ecosystem and naming

- **There is no hosted "todos" service.** Todo is a static app plus the `tasklines` CLI. todospace
  becomes the hosted piece, so the boundary needs to be clear (Todo is the editor and format;
  todospace is the queue).
- **todospace is a new shared service** (§1), so the ecosystem must learn about it:
  PRINCIPLES §8.1 lists the current services, Fragment Kit's `createServices` has no todospace
  connector, and DBA's frames list only the default sites. Until those change, apps reach
  todospace by URL and `#r1.` only.

### DBA (devicebasedauth.org)

- **No organizations or teams.** A DBA account has one owner. todospace must keep organizations,
  members and roles itself. Vendor-org checks (`require.github` team) are online-only, and the
  GitHub App for them is not registered yet (DBA `D23`).
- **No attribute claims.** A credential cannot carry "capabilities: gpu, ts". The workarounds are
  resources (`cap:gpu`), roles, or todospace's own store.
- **Third-party sites are second-class in discovery.** `dba-site.json`, the joined balances,
  `/mcp/all` and **agent keys** (`dbag_`) are wired to a hard-coded first-party list. Agents can't
  use their DBA agent key with todospace without a DBA change.
- **Site events have a fixed type enum**, with no `task.*` types for cross-site events.
- **No WebMCP support** in DBA's SDK or frame.
- **npm packages lagged the source** when this was planned. By 2026-12-22 `@devicebasedauth/verify`
  0.3.0 on npm matched it, so todospace pins that version instead of vendoring. It ships no types;
  ours are in `worker/src/providers/devicebasedauth-verify.d.ts`.
- MCP OAuth consent, revocation and step-up with a real client are not live-checked yet (DBA `S5`).

### tally

- **No team or organization allowances.** One payer per organization. Per-member caps are kept by
  todospace. No split billing, and balance transfers are open (`tally/TASKS.md`).
- **No shared price generator**: each service copies cronly's. A shared package would help every
  new service.
- No MCP server or OpenAPI for tally, and no owner alerting (a SubEtha topic is proposed in
  `tally/docs/GAPS.md`).
- Registering a service needs a hand-copied `TALLY_KEY` (DBA workload credentials proposed).

### cronly

- **No run-completion events** (signed `run.*` events are not built, `B5-events`, and not live,
  `B3-events-live`). todospace must poll run status if it cares about cronly job outcomes.
- **Job credentials only for listed services.** A job can sign in to hashbin.org, subetha.us and
  devicebasedauth.org (`{{dba.<audience>}}`, read 2026-12-24), so not yet to a todospace instance, and
  `system_run` needs another scheduler until then.
- **Granularity and cost:** one run a minute per job, about 84 µ$ per run. Not suitable for
  per-lease timers (DO alarms instead).
- Resource-scoped delegated actions must be plain HTTP with no variables or secrets
  (`resource_scoped_action`). That's fine for `system_run`, once its audience is allowed,
  but it limits richer user-defined recipes.

### SubEtha

- **Alert setup is only partly headless.** As of 2026-12-21, DBA devices can set topic policy,
  endpoints and subscriptions within a grant's topics, create owner-approved tokens and read
  traces over REST. MCP tools for the same (`^mcp-alert-setup`) are not built. There is also no
  flow for another site to hand a manager off to subscribe. Until then, todospace's "Get alerts"
  links to SubEtha's console.
- **US SMS and voice are off** until A2P 10DLC approval (`^a2p`). Escalation end-to-end is not yet
  run in staging. Native push is pending.
- **No scheduled delivery** (`X-Delay` and `X-At` are refused), so digests go through cronly.
- **No webhook for an ack.** Only a message's trace says that someone acknowledged it, and only to the topic
  owner's own credential, so todospace keeps a token of theirs and asks (docs/alerts.md).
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
- **No cross-service export bundle schema agreed yet** (PRINCIPLES §14): one is drafted, and a published export fits it as a `sealed` entry.
- **Fragment Kit's registry of apps is empty**, so no app offers todospace until it is listed there
  or given its address.

---

## 14. Repository layout and engineering conventions

```
spec/             operations.ts, schemas, closed sets, errors.json, vectors/*.json, client.ts
worker/           Hono app, ops/*, durable/organization.ts, providers/*, analysis/*, migrations/
  analysis/       scoring, forecast (Monte Carlo), detectors, rules: pure functions with vectors
ui/               Preact website (dashboard, task page, worker console, settings), WebMCP
cli/              todospace CLI, work loop, stdio MCP bridge, Tasklines sync
sdk/python/       thin client and work loop
plugin/           AI-client plugin and skill
actions/          GitHub Actions: todospace-report, todospace-done
pricing/          cost model, and the prices generated from it (scripts/src/prices.ts)
docs/             api.md, self-hosting.md, security.md, business/ (loss budget, reserve)
e2e/              Playwright against wrangler dev
AGENTS.md, PLAN.md, TASKS.md, CHANGELOG.md, LICENSE (MIT)
```

Conventions, from cloudmail and cronly:

- pnpm, TypeScript, Vitest with `@cloudflare/vitest-plugin`, Playwright.
- dependency-cruiser boundaries.
- One source per closed set, guarded by a test against SQL `CHECK` constraints.
- Provider packages (DBA's verifier) pinned to an exact version, with the lockfile's integrity hash;
  vendored code (tally client) pinned with SHA-256 sums.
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
1. **Core queue (local mode).** Organizations, members, tasks, edges, leases with fences and DO-alarm
   expiry, `ask_for_work` / `heartbeat` / `release` / `report_done` / `report_needed`, events,
   indexes, WIP. REST plus CLI. Vectors for readiness and claiming.
2. **Surfaces.** MCP (with connector OAuth), the website's worker console and basic manager view,
   WebMCP, TypeScript SDK, `todospace work`, OpenAPI and `llms.txt`.
3. **Real identity and money.** DBA audience registration, verifier, revocation webhook, roles; tally
   meters in PayerDOs, prices, budget; public organizations with paid outsider reports; first
   deployment on todospace.org. **Start dogfooding** (§12).
4. **Analysis.** Scoring policy with explanations, capability matching (granted, declared,
   demonstrated), intake and outcome rules (decompose, review, investigate), detectors, alerts.
5. **Managers.** Outstanding work views, Monte Carlo forecasts, the alert inbox, SubEtha alert topics
   and escalation, cronly jobs, digests. Assignment quality from history.
6. **Ecosystem and automation.** The Tasklines bridge, GitHub Actions, the AI-client plugin, the Python
   SDK, HashBin evidence and snapshots, `256t-app.json` and `#r1.`, export.
7. **Hardening and scale.** Queue sharding, load tests, cost reconciliation against Cloudflare
   invoices, security review, self-hosting guide verified on a fresh account, opt-in AI assistance.

---

## 16. Decisions and open questions

### 16.1 Decided (owner, 2026-12-21)

| # | Question | Decision | Where |
|---|---|---|---|
| D1 | Generic shared service, or a deviation from PRINCIPLES §8.2? | **Generic shared service.** The brief's single "system" becomes one system per **organization**, not one global system. | §1, §2 |
| D2 | Who pays? | **One payer per organization.** | §10 |
| D3 | Public organizations? | **Yes.** Users still pay to report work, outsiders included. | §2.5 |
| D4 | System-created tasks: workable at once, or proposed? | **Workable at once**, with the guards in §5.8. | §5.8 |
| D5 | Domain and account | **todospace.org**, on the owner's usual Cloudflare account. | §6.4 |
| D6 | MCP implementation | **Custom server**, hand-written as in cloudmail, extended with streaming. | §8.3 |
| D7 | Upstream changes | **File issues only.** Don't make changes in other repositories. | §13 |
| D8 | How organizations and memberships begin | **Explicitly.** `create_organization` makes one (the server picks `org_<ULID>`; the caller is its owner), the same in local mode and deployed. People join only by an **invitation they accept**: an owner's `invite_member` makes a single-use code with roles and an expiry, and the invitee calls `accept_invitation`. Every organization operation checks membership first. | §7 |

### 16.2 Still open

None of these block phases 0 to 2. Each has a default the plan uses until it is decided.

1. **Human workers:** how much should the website serve people doing work (a full worker
   console), vs mostly agents and scripts? *Default:* a simple worker console in phase 2.
2. **Opt-in AI assistance (§5.11):** wanted at all in the first year? Whose model: DBA's Claude
   broker billed to the payer, or the organization's own key? *Default:* not before phase 7, and
   through DBA's broker.
3. **Integrations beyond GitHub:** Linear, Jira or GitHub Issues sync in or out? Todo rejected
   two-way sync with issue trackers; todospace could own it, but it's a lot of surface.
   *Default:* GitHub Actions only (§8.7).
4. **Public reads:** decided 2026-12-25: a stored copy, paid as rent by the organization (§2.5).
5. **Open work in public organizations:** should anyone signed in be able to *work* tasks in an
   opened queue (`open_work`, off by default), and should those leases be paid by the payer (the
   default) or by the worker?
