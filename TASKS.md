# todospace: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md).
The design is in [PLAN.md](PLAN.md); section numbers below refer to it. Check this file with
`npx --yes github:curtcox/todo#v0.1.0 check --strict`.

- **Last updated:** 2026-12-21
- **Phase:** planning. Nothing is built.

- @curt Owner can:decide,review,release,ops
- @claude Coding agent can:ts,tests,docs,ci

## Decisions needed first

- [ ] Decide whether todospace is a generic shared service or declares a deviation from PRINCIPLES §8.2 ^q-ecosystem who:curt needs:decide
  PLAN §1 and §16 Q1.
- [ ] Decide the payer model: one payer per workspace, or each worker pays ^q-payer who:curt needs:decide
  PLAN §10 and §16 Q2.
- [ ] Decide whether public workspaces exist ^q-public who:curt needs:decide
  PLAN §16 Q3.
- [ ] Decide whether system-created tasks start open or proposed ^q-system-tasks who:curt needs:decide
  PLAN §5.8 and §16 Q5.
- [ ] Choose the domain and the Cloudflare account for the first instance ^q-domain who:curt needs:decide,ops
  PLAN §16 Q7.
- [ ] Choose the MCP implementation: official SDK on Workers or cloudmail's hand-written server ^q-mcp who:curt needs:decide
  PLAN §8.3 and §16 Q8.

## Phase 0. Scaffold

- [ ] Add an MIT LICENSE and an AGENTS.md that links PRINCIPLES and lists deviations ^agents who:claude needs:docs
- [ ] pnpm workspace with spec, worker, ui and cli packages; TypeScript, ESLint and dependency-cruiser ^scaffold who:claude needs:ts after:agents
- [ ] CI: lint, typecheck, tests and `tasklines check --strict` on TASKS.md ^ci who:claude needs:ci after:scaffold
- [ ] Copy cloudmail's one-operation-list pattern: operations.ts, the operation runner, REST generation, OpenAPI ^oplist who:claude needs:ts after:scaffold
  PLAN §9. Keep it close enough to cloudmail's that it can later move to a shared package.
- [ ] Local mode: LocalDev auth, a stub DBA issuer, a fake tally, recorders for SubEtha and cronly ^local-mode who:claude needs:ts after:oplist
  PLAN §6.3.
- [ ] Instance files rendered to Wrangler configs; only example.com and .test in the repository ^instances who:claude needs:ts after:scaffold

## Phase 1. Core queue

- [ ] WorkspaceDO with its SQLite schema: tasks, edges, leases, attempts, events, alerts, policies ^schema who:claude needs:ts after:oplist
  PLAN §2 and §6.1. Every closed set declared once in spec, with a test against SQL CHECK constraints.
- [ ] Directory in D1: workspaces, memberships, invitations ^directory who:claude needs:ts after:schema
- [ ] Readiness: unmet-dependency counts, cycle refusal, parts inherit dependencies ^readiness who:claude needs:ts,tests after:schema
  PLAN §5.2. Vectors in spec/vectors/readiness.json.
- [ ] Leases with fences, heartbeats and expiry by DO alarm ^leases who:claude needs:ts,tests after:schema
  PLAN §5.6. Vectors for stale-fence refusal and expiry.
- [ ] ask_for_work with its closed set of outcomes, WIP limits and resuming held leases ^ask who:claude needs:ts,tests after:readiness,leases
  PLAN §3.1 and §5.7. Long-poll with wait_s.
- [ ] report_done (done, decomposed, failed) and report_needed, idempotent ^report who:claude needs:ts,tests after:ask
  PLAN §3.3 and §3.4. Decomposition is atomic; parts may keep the first lease.
- [ ] Indexes: ready by capability signature, state, queue, parent, worker, due, tags, FTS5 ^indexes who:claude needs:ts after:schema
  PLAN §5.1.
- [ ] CLI generated from the operation list, with `todospace work -- <command>` ^cli who:claude needs:ts after:report
  PLAN §8.4.

## Phase 2. Surfaces

- [ ] MCP server at /mcp with tools filtered by permission, resources and prompts ^mcp who:claude needs:ts after:report,q-mcp
  PLAN §8.3.
- [ ] Website: worker console and a basic manager view ^ui-basic who:claude needs:ts after:report
  PLAN §8.1.
- [ ] WebMCP registration for operations marked webmcp ^webmcp who:claude needs:ts after:ui-basic
- [ ] TypeScript SDK with a worker() loop helper ^sdk-ts who:claude needs:ts after:report
- [ ] Playwright end-to-end tests against wrangler dev ^e2e who:claude needs:tests after:ui-basic

## Phase 3. Identity, money and first deployment

- [ ] DBA audience file, action catalog, vendored verifier, revocation webhook ^dba who:claude needs:ts after:report
  PLAN §7.
- [ ] Register the todospace audience with DBA ^dba-register who:curt needs:ops after:dba,q-domain
- [ ] Roles kept by todospace, intersected with the DBA grant ^roles who:claude needs:ts after:dba,q-ecosystem
- [ ] tally meter in the WorkspaceDO, budgets, per-member caps ^tally who:claude needs:ts after:report,q-payer
  PLAN §10.
- [ ] Cost model, price generator and CI margin checks; GET /v1/prices ^prices who:claude needs:ts,ci after:tally
- [ ] Register todospace with tally and store TALLY_KEY ^tally-register who:curt needs:ops after:tally
- [ ] First staging deployment ^staging who:curt needs:ops after:dba-register,tally-register,instances
- [ ] Dogfood: import this TASKS.md into a staging workspace and work it with Claude Code sessions ^dogfood who:curt needs:ops after:staging,mcp
  PLAN §12.

## Phase 4. Analysis

- [ ] Scoring policy with stored explanations and dry run ^scoring who:claude needs:ts,tests after:indexes
  PLAN §5.3.
- [ ] Capabilities: granted, declared and demonstrated, with a vocabulary and aliases ^capabilities who:claude needs:ts after:ask
  PLAN §5.5.
- [ ] Rules for system-created tasks: decompose, review, investigate, root cause, repeat ^rules who:claude needs:ts,tests after:report,q-system-tasks
  PLAN §5.8. With runaway guards and dry-run reports.
- [ ] Detectors and alerts with dedup, ack and auto-resolve ^detectors who:claude needs:ts,tests after:scoring
  PLAN §5.9 and §5.10.

## Phase 5. Managers

- [ ] Outstanding-work views and cumulative flow ^outstanding who:claude needs:ts after:indexes
  PLAN §4.1.
- [ ] Monte Carlo forecasts with seeded vectors and the critical chain ^forecast who:claude needs:ts,tests after:scoring
  PLAN §4.2.
- [ ] SubEtha alert topics with escalation and two-way acks ^alerts-subetha who:claude needs:ts after:detectors
- [ ] cronly jobs for system runs and the daily digest ^cronly who:claude needs:ts after:dba
- [ ] Assignment quality from history: affinity and exclusion rules ^assignment who:claude needs:ts after:capabilities

## Phase 6. Ecosystem and automation

- [ ] Tasklines import, export and two-way sync with TASKS.md files ^tasklines-bridge who:claude needs:ts after:report
  PLAN §8.9.
- [ ] GitHub Actions todospace-report and todospace-done using setup-dba ^gh-actions who:claude needs:ci after:dba
- [ ] AI-client plugin and worker skill ^plugin who:claude needs:ts,docs after:mcp
- [ ] Python SDK with the work loop ^sdk-py who:claude after:report
- [ ] HashBin evidence, audit snapshots and exports ^hashbin who:claude needs:ts after:dba
- [ ] Serve 256t-app.json and answer #r1. pick and report ^ecosystem-citizen who:claude needs:ts after:ui-basic
- [ ] Workspace export in a documented schema ^export who:claude needs:ts after:report

## Phase 7. Hardening

- [ ] Shard large workspaces by queue ^sharding who:claude needs:ts after:ask
- [ ] Load tests for claims per second per workspace ^load-tests who:claude needs:tests after:ask
- [ ] Reconcile meters against the Cloudflare invoice ^reconcile who:curt needs:ops after:prices
- [ ] Security review ^security who:claude needs:ts after:dba,report
- [ ] Verify the self-hosting guide on a fresh account ^self-host who:curt needs:ops after:staging

## Upstream gaps

PLAN §13. Filed or proposed in the other repositories.

- [ ] DBA: list registered third-party sites in discovery, /mcp/all and agent keys #external ^up-dba-sites
- [ ] DBA: allow task event types in site events #external ^up-dba-events
- [ ] DBA: organizations, or attribute claims for capabilities #external ^up-dba-orgs
- [ ] tally: team allowances and a shared price generator #external ^up-tally
- [ ] cronly: signed run-completion events #external ^up-cronly-events
- [ ] SubEtha: headless alert setup by device or MCP #external ^up-subetha-headless
- [ ] Tasklines: a namespaced extension field convention #external ^up-tasklines
- [ ] Extract cloudmail's operation-list generator into a shared package #external ^up-oplist
