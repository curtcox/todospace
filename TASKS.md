# todospace: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md).
The design is in [PLAN.md](PLAN.md); section numbers below refer to it. Check this file with
`npx --yes github:curtcox/todo#v0.1.0 check --strict`.

- **Last updated:** 2026-12-21
- **Phase:** 0 (scaffold) done; 1 (core queue) next.

- @curt Owner can:decide,review,release,ops
- @claude Coding agent can:ts,tests,docs,ci

## Decisions

PLAN §16. Open questions that don't block early phases are listed there, not here.

- [x] Generic shared service; one system per organization, not one global system ^q-ecosystem who:curt needs:decide done:2026-12-21
  PLAN §1 and §16 D1.
- [x] One payer per organization ^q-payer who:curt needs:decide done:2026-12-21
  PLAN §10 and §16 D2.
- [x] Public organizations exist, and reporting work always costs the reporter or payer ^q-public who:curt needs:decide done:2026-12-21
  PLAN §2.5 and §16 D3.
- [x] System-created tasks are workable at once ^q-system-tasks who:curt needs:decide done:2026-12-21
  PLAN §5.8 and §16 D4.
- [x] todospace.org on the owner's usual Cloudflare account ^q-domain who:curt needs:decide done:2026-12-21
  PLAN §6.4 and §16 D5.
- [x] A custom MCP server, hand-written as in cloudmail and extended with streaming ^q-mcp who:curt needs:decide done:2026-12-21
  PLAN §8.3 and §16 D6.
- [x] File upstream issues only; make no changes in other repositories ^q-upstream who:curt needs:decide done:2026-12-21
  PLAN §13 and §16 D7.

## Phase 0. Scaffold

- [x] Add an MIT LICENSE and an AGENTS.md that links PRINCIPLES and lists deviations ^agents who:claude needs:docs done:2026-12-21
  LICENSE (MIT), AGENTS.md (map, commands, conventions, principles, no deviations), CLAUDE.md pointing to it.
- [x] pnpm workspace with spec, worker, ui and cli packages; TypeScript, ESLint and dependency-cruiser ^scaffold who:claude needs:ts after:agents done:2026-12-21
  Tool versions pinned as in cloudmail. Each package typechecks and has a test; the Worker answers /health under Miniflare; the UI builds into worker/public. Boundaries forbid cycles and cross-package imports.
- [x] CI: lint, typecheck, tests and `tasklines check --strict` on TASKS.md ^ci who:claude needs:ci after:scaffold done:2026-12-21
  .github/workflows/ci.yml: tasklines, check:arch, typecheck, UI build, tests, and the example instance rendered and accepted by `wrangler deploy --dry-run`. Checks out by hand: the repository uses SHA-256 object ids.
- [x] Copy cloudmail's one-operation-list pattern: operations.ts, the operation runner, REST generation, OpenAPI ^oplist who:claude needs:ts after:scaffold done:2026-12-21
  PLAN §9. Keep it close enough to cloudmail's that it can later move to a shared package.
  spec: operations (names typed, checkOperations), schema, scopes and roles, errors, OpenAPI, client. worker: runOperation (auth, scope, dry run, validation, idempotency with request hashes, refusing a reused key), createApp from any operation list, /v1/openapi.json, /llms.txt, whoami. Tested with sample operations (22 worker tests, 10 spec tests).
- [x] Local mode: LocalDev auth, a fake tally, recorders for SubEtha, cronly and HashBin ^local-mode who:claude needs:ts after:oplist done:2026-12-21
  PLAN §6.3. Provider adapters (ledger, messaging, scheduler, content) with local stand-ins that record to D1; /dev/recordings and /dev/ledger in local mode only; 256t CIDs with vectors. The stub DBA issuer moved to ^dba.
- [x] Instance files rendered to Wrangler configs; only example.com and .test in the repository ^instances who:claude needs:ts after:scaffold done:2026-12-21
  spec/src/instance.ts and spec/instance.schema.json; `todospace instance check|render|schema`; cli/test/generic.test.ts.

## Phase 1. Core queue

- [ ] OrgDO with its SQLite schema: tasks, edges, leases, attempts, events, alerts, policies ^schema who:claude needs:ts after:oplist
  PLAN §2 and §6.1. Every closed set declared once in spec, with a test against SQL CHECK constraints.
- [ ] Directory in D1: organizations, memberships, invitations ^directory who:claude needs:ts after:schema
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

- [ ] Custom MCP server at /mcp: tools filtered by permission, resources, prompts, SSE streaming for waits and notifications ^mcp who:claude needs:ts after:report,q-mcp
  PLAN §8.3. Conformance test against the MCP spec's examples; check with real clients.
- [ ] Website: worker console and a basic manager view ^ui-basic who:claude needs:ts after:report
  PLAN §8.1.
- [ ] WebMCP registration for operations marked webmcp ^webmcp who:claude needs:ts after:ui-basic
- [ ] TypeScript SDK with a worker() loop helper ^sdk-ts who:claude needs:ts after:report
- [ ] Playwright end-to-end tests against wrangler dev ^e2e who:claude needs:tests after:ui-basic

## Phase 3. Identity, money and first deployment

- [ ] DBA audience file, action catalog, vendored verifier, revocation webhook, a stub DBA issuer for local mode ^dba who:claude needs:ts after:report
  PLAN §7.
- [ ] Register the todospace audience with DBA ^dba-register who:curt needs:ops after:dba,q-domain
- [ ] Roles kept by todospace, intersected with the DBA grant ^roles who:claude needs:ts after:dba,q-ecosystem
- [ ] PayerDO per paying account with the tally meter; reserve from the OrgDO; budgets and per-member caps ^tally who:claude needs:ts after:report,q-payer
  PLAN §6.1 and §10.
- [ ] Cost model, price generator and CI margin checks; GET /v1/prices ^prices who:claude needs:ts,ci after:tally
- [ ] Register todospace with tally and store TALLY_KEY ^tally-register who:curt needs:ops after:tally
- [ ] Public organizations: visibility, cached public views, outsider reports paid by the reporter, reporter limits and blocks ^public-orgs who:claude needs:ts after:tally,roles,q-public
  PLAN §2.5.
- [ ] Keep the todospace.org instance file outside the repository; set up the zone and a staging subdomain ^instance-org who:curt needs:ops after:instances
  PLAN §6.4.
- [ ] First staging deployment on todospace.org ^staging who:curt needs:ops after:dba-register,tally-register,instance-org
- [ ] Dogfood: import this TASKS.md into a staging organization and work it with Claude Code sessions ^dogfood who:curt needs:ops after:staging,mcp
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
- [ ] Organization export in a documented schema ^export who:claude needs:ts after:report

## Phase 7. Hardening

- [ ] Shard large organizations by queue ^sharding who:claude needs:ts after:ask
- [ ] Load tests for claims per second per organization ^load-tests who:claude needs:tests after:ask
- [ ] Reconcile meters against the Cloudflare invoice ^reconcile who:curt needs:ops after:prices
- [ ] Security review ^security who:claude needs:ts after:dba,report
- [ ] Verify the self-hosting guide on a fresh account ^self-host who:curt needs:ops after:staging

## Upstream issues filed

PLAN §13. Decided 2026-12-21: file an issue in each repository and make no changes there.

- [x] DBA: let registered third-party sites join discovery, /mcp/all and agent keys #external ^up-dba-sites who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/device-based-auth/issues/7
- [x] DBA: allow task event types in site events #external ^up-dba-events who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/device-based-auth/issues/8
- [x] DBA: organizations with roles, or service-readable attribute claims #external ^up-dba-orgs who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/device-based-auth/issues/9
- [x] DBA: frames that reach newly registered services #external ^up-dba-frames who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/device-based-auth/issues/10
- [x] tally: team allowances #external ^up-tally who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/tally/issues/2
- [x] tally: a shared price generator and margin check #external ^up-tally-prices who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/tally/issues/3
- [x] cronly: signed run completion and failure events #external ^up-cronly-events who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/cronly/issues/4
- [x] SubEtha: MCP alert setup and a hand-off flow for subscribing from another site #external ^up-subetha-headless who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/subetha/issues/7
- [x] Todo: a Tasklines convention for extension fields #external ^up-tasklines who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/todo/issues/2
- [x] cloudmail: extract the operation-list generator into a shared package #external ^up-oplist who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/cloudmail/issues/1
- [x] Fragment Kit: add todospace to PRINCIPLES §8.1 and a connector #external ^up-fragkit who:claude needs:docs done:2026-12-21
  https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/issues/11
