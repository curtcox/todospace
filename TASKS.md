# todospace: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md).
The design is in [PLAN.md](PLAN.md); section numbers below refer to it. Check this file with
`npx --yes github:curtcox/todo#v0.1.0 check --strict`.

- **Last updated:** 2026-12-22
- **Phase:** 0 to 2 are mostly done (open: WebMCP, the SDK); 3 (identity, money and first deployment) is next. Tech debt comes before features.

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
- [x] Organizations begin with create_organization; people join by accepting an invitation ^q-directory who:curt needs:decide done:2026-12-21
  PLAN §7 and §16 D8. Asked while working ^directory.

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

## Architecture cleanup

From an architecture review on 2026-12-21: places where a constant or rule is written twice, or a
boundary is kept only by convention. Do these before phase 1 multiplies them.

- [x] dry_run on a write must not coerce its JSON body ^dryrun-coerce who:claude needs:ts,tests after:oplist done:2026-12-21
  worker/src/http.ts passes `coerce: isBodyless(op) || "dry_run" in raw`, so `POST ?dry_run=1` with `{"n":"3"}` passes validation while the same call without dry_run fails. Coerce only what arrives as strings (query and path parameters). Test: a dry run and a real run of the same request validate the same way.
  Done: spec's coerceString converts text (path and query values) to declared types; REST applies it where it reads text, and the runner validates without coercion. worker/test/http.test.ts checks that a dry run and a real run of the same body answer alike (it failed before the fix), and that int path params on a POST are coerced.
- [x] One module for the wire conventions the client, REST surface, runner and OpenAPI share ^wire who:claude needs:ts,tests after:dryrun-coerce done:2026-12-21
  Path templates (parse, match, fill, the Hono form: the `\{(\w+)\}` regex is in four places), reserved parameters (dry_run is handled in five), array encoding in query strings, and `acceptsDryRun(op)` and `acceptsIdempotencyKey(op)` beside `isBodyless`. The runner accepts dry_run on every readOnly operation but OpenAPI advertises it only for `dryRun` ones: pick one rule and use the predicate in both.
  Done: spec/src/wire.ts holds path templates, query encoding and text coercion, the reserved parameters (dry_run, validated by the runner for every surface, read only from the query by REST), acceptsDryRun and acceptsIdempotencyKey, and the Idempotency-Key header and schema. Rule chosen: reads and dryRun writes accept dry_run, and OpenAPI now advertises it on both. checkOperations refuses reserved names in an input. Tests: OpenAPI advertises dry_run where the runner accepts it; dry_run in a body or not boolean is refused; every sample operation round-trips from the client's requestFor through REST to its handler unchanged.
- [x] Handler input typed from the operation's input schema ^typed-input who:claude needs:ts after:oplist done:2026-12-21
  Infer TypeScript types from the `s.*` builders (or generate them), so HANDLERS is typed per operation and handlers never cast `input.x as string`.
  Done: spec Schema<T> carries the type of the values it accepts; the s.* builders set it (s.obj makes "?" keys optional), validate returns it, and Operation<N, I, P> keeps it with defineOperation. InputOf<N> types the client's call(); HandlersFor<O> types each handler by its own operation, erased only in eraseHandlers (worker/src/ops/types.ts), which the runner calls after validating. @ts-expect-error tests in worker/test/http.test.ts fail typecheck if a handler takes the wrong input.
- [x] Handler context typed by the operation: principal non-null unless the operation is public ^typed-ctx who:claude needs:ts after:typed-input done:2026-12-21
  The runner already refuses anonymous calls to non-public operations, yet whoami checks again (worker/src/ops/meta.ts) and every handler would copy it. Remove the re-check.
  Done: OpCtx<P> types the principal; HandlersFor gives non-public operations a non-null principal (Operation's P, kept by defineOperation). whoami no longer re-checks. A @ts-expect-error test fails typecheck if a public handler uses the principal without a null check. AGENTS.md (One operation list) says so.
- [x] Scope properties declared on the scope set ^scope-attrs who:claude needs:ts done:2026-12-21
  "Only the system holds system:run" is a filter in spec/src/actions.ts and again in worker/src/auth/local.ts. Declare scopes as records (for example `systemOnly`) and derive ROLE_SCOPES.owner and LOCAL_DEFAULT_SCOPES from them.
  Done: spec/src/actions.ts declares SCOPE_DEFINITIONS (name, summary from PLAN §7, systemOnly); SCOPES, GRANTABLE_SCOPES and isSystemOnly derive from it, and ROLE_SCOPES.owner and LOCAL_DEFAULT_SCOPES use GRANTABLE_SCOPES. system:run now appears once in the source; the spec test checks no role holds a system-only scope.
- [x] Environment names in @todospace/spec ^environments who:claude needs:ts done:2026-12-21
  ENVIRONMENTS lives in worker/src/env.ts while spec/src/instance.ts writes "production" and "staging" as literals. Move the set to spec and type the renderer's output by it.
  Done: spec/src/environments.ts declares each environment with deployed, localDev and production; worker/src/env.ts's allowsLocalDev and isProduction read it (an unknown name allows nothing), and the renderer uses deployedEnvironment. Unused isLocal and isTest removed; AGENTS.md (Environment checks) updated.
- [x] The Worker's provider variables derived from PROVIDER_VARS ^env-vars who:claude needs:ts done:2026-12-21
  A mapped type over PROVIDER_VARS replaces the hand-typed LEDGER_PROVIDER and the rest in worker/src/env.ts, and the `env as unknown as Record<…>` cast in worker/src/providers/index.ts.
  Done: PROVIDER_VARS keeps its literal names; spec's ProviderVars type gives Env its provider variables, so providerChoice reads them without a cast. RENDERED_VARS is typed, and worker/src/env.ts checks at compile time that the Worker declares every variable the renderer writes (checked by adding an undeclared one: typecheck fails). The spec test checks the renderer writes every one.
- [x] Providers chosen from a declarative registry ^provider-registry who:claude needs:ts,tests after:env-vars done:2026-12-21
  `{ kind: { choice: factory } }`, typed by ProviderChoice<K> as HANDLERS is by OperationName, so a provider choice without an implementation does not compile. Replaces the procedural checks in providers() and providerChoice().
  Done: worker/src/providers/index.ts keeps a REGISTRY typed by ProviderChoice<K>: each choice maps to a factory or NOT_BUILT, so a choice added in spec without an entry does not compile (checked by adding one). providerChoice returns the typed choice; the provider-selection tests pass unchanged.
- [x] One owner for each local-mode table ^dev-tables who:claude needs:ts,tests done:2026-12-21
  worker/src/dev.ts writes dev_ledger directly and the recorder's clear() deletes the ledger's tables. The local ledger owns dev_ledger and dev_reservations (set a balance, reset); dev.ts and the recorder go through it. worker/test/setup.ts takes its table list from the migrations instead of a list of its own.
  Done: worker/src/providers/local.ts owns dev_ledger and dev_reservations and offers localLedgerAdmin (setBalance, balance, reset); dev.ts and the provider tests use it instead of SQL. The recorder clears only dev_recordings; DELETE /dev/recordings still resets both, now explicitly. worker/test/setup.ts reads its table list from the migrations.
- [x] Closed sets in SQL CHECK constraints tested against spec ^sql-closed-sets who:claude needs:ts,tests done:2026-12-21
  dev_recordings.provider repeats PROVIDER_KINDS, and the reservation states exist only in SQL. Declare the states once and add the test PLAN §14 promises, so ^schema starts with it.
  Done: RESERVATION_STATES in spec/src/providers.ts; the local ledger binds typed states instead of writing them into SQL. worker/test/closed-sets.test.ts compares every CHECK (… IN …) in the migrations with its spec set and fails on a CHECK with no entry (checked by dropping a value from a migration). ^schema adds its columns to SPEC_SETS there.
- [x] run_worker_first tested against the app's routes ^worker-first who:claude needs:tests done:2026-12-21
  worker/wrangler.jsonc lists /v1/*, /mcp, /dev/*, /llms.txt and /health a second time. A test fails when createApp registers a top-level route the list misses.
  Done: worker/test/routes.test.ts fails when the app registers a route wrangler.jsonc's run_worker_first does not reach (checked by dropping /llms.txt). vitest.config.ts passes the list in as TEST_RUN_WORKER_FIRST; parseJsonc moved from the CLI to spec/src/jsonc.ts so both use one parser.
- [x] The error schema and the service's description written once ^shared-text who:claude needs:ts done:2026-12-21
  spec/src/openapi.ts writes the Error schema by hand beside ErrorBody, and the service and auth descriptions are repeated in openapi.ts and llms.txt.
  Done: spec/src/errors.ts declares ERROR_BODY_SCHEMA, which OpenAPI publishes and ErrorBody is inferred from; worker/test/app.test.ts validates real error replies against it. spec/src/about.ts holds the service and auth summaries, the untrusted-text warning and the discovery paths that http.ts serves; llmsTxt moved to spec/src/llms.ts beside openApi.
- [x] The UI's fetch rule names a file that exists ^ui-fetch-rule who:claude needs:ts done:2026-12-21
  eslint.config.mjs exempts ui/src/transport.ts, which does not exist, while AGENTS.md says the UI calls operations through spec's client. Make them agree.
  Done: eslint.config.mjs no longer exempts the missing ui/src/transport.ts; fetch is refused everywhere in ui/src, and the message points to spec's createClient, which takes the headers and fetch the UI needs (checked with a throwaway file calling fetch: lint fails).

## Checks that would have caught these

Find and add tools that flag the issues above in `pnpm check` (so in CI) and before each release, so
the next ones are caught by the build instead of a review. Turn each tool on in the same change that
fixes what it flags, or after.

- [x] Survey tools for duplication, closed-set literals, unsafe casts, dead config references, table and route ownership and surface contracts; choose which to adopt ^tools-survey who:claude needs:ts,ci,docs done:2026-12-21
  Run each candidate against the commit before the architecture cleanup and record which of the issues above it flags. The tasks below are the likely candidates: add or drop tasks as the survey finds. Record the chosen checks in AGENTS.md (Conventions).
  Done: docs/checks.md. Thirteen candidates (and a cast count for the ratchet) ran against the code before and after the cleanup. Seven of the thirteen problems were flagged by something: strict lint, cross-file literals, closed-set literals, table ownership and config paths. The other six are now guarded by tests and types from the cleanup. Adopted: the tasks below as revised. Dropped: jscpd, sonarjs, Spectral, type-coverage. New: ^tools-fuzz (Schemathesis split out, after ^report) and ^method-405 (a bug it found). Prototypes in scripts/survey/; AGENTS.md (Map, Conventions) points to the decisions.
- [x] typescript-eslint no-unsafe-type-assertion, no-unnecessary-type-assertion and no-unnecessary-condition, with today's assertions recorded so only new ones fail ^tools-ts-strict who:claude needs:ts,ci after:tools-survey done:2026-12-21
  docs/checks.md: flagged ^env-vars and the cast ^typed-input removed. Not the whole strictTypeChecked set: the rest is style (46 findings at the baseline). Keep `JSON.stringify(v) ?? "null"` in worker/src/idempotency.ts, a false positive, with a comment. Prototype: scripts/survey/eslint.strict.mjs.
  Done: eslint.config.mjs turns on the three rules for all source, fails on disable comments without a reason (eslint-comments require-description) and on ones that no longer suppress anything. Of the 20 findings, 13 were removed with typed helpers instead of casts (keysOf, isRecord, isProviderKind, isPrincipalKind, assertInstance, s.record, Response.json); 7 remain, each disabled where it stands with its reason (outside data, the two documented erasure points, a JSON.stringify typing gap). Probed: a new cast, a reasonless disable and a stale disable each fail lint.
- [x] A cross-file repeated-literal check, with a checked-in list of accepted repeats ^tools-dup who:claude needs:ts,ci after:tools-survey done:2026-12-21
  docs/checks.md: flagged ^wire, ^scope-attrs and ^environments, where jscpd and sonarjs flagged nothing (the problems were single-line repeats across files). Leave out error codes and JSON Schema type names; a new repeat fails. Prototype: scripts/survey/cross-file-literals.mjs.
  Done as scripts/src/dup.ts on a shared TypeScript-checker scanner (scripts/src/literals.ts), run by check:repo. Literals the compiler checks against a literal union are uses, not copies, and are left out: typed closed-set values, case and === comparisons, typeof names, keys a record type declares. So are error codes and JSON Schema and typeof type names, and strings under 6 characters. Accepted repeats are in scripts/accepted.json, each with a reason; an entry no longer repeated fails too. Of the 8 repeats at head, 7 were fixed: worker answers go through apiJson (worker/src/respond.ts, never cached), plus noRoute(), LOCALDEV_SCHEME, SERVICE_NAME and JSON_MEDIA_TYPE. One is accepted: "worker", three unrelated meanings.
- [x] An ESLint rule against closed-set values written as untyped literals ^tools-closed-set-lint who:claude needs:ts,ci after:tools-dup done:2026-12-21
  docs/checks.md: flagged ^environments. Untyped mode only: every literal also catches the error codes passed to ApiError, which is their intended use. Its 9 findings at head include the client typing error codes as string. Prototype: scripts/survey/closed-sets.mjs.
  Done as a repository check (scripts/src/closed-sets.ts, run by check:repo), not an ESLint rule: it shares the duplicate check's TypeScript-checker scanner, and an ESLint config cannot load the spec's TypeScript. A closed set is any string-literal union type @todospace/spec exports, found through the checker, so new sets need no listing (10 sets today; ProviderChoiceName was added so provider names count). It flags untyped literals equal to a value, outside the as-const declaration. Of the 8 findings at head, 7 were fixed: the client's fallback error codes satisfy ErrorCode, LOCAL_DEFAULT_KIND, LOCAL_PROVIDER, and a reworded message. One coincidence is accepted: the CLI's worker/ folder. Accepted exceptions for both literal checks now live in scripts/accepted.json, validated by a spec schema.
- [x] Ownership rules: routes registered only in worker/src/http.ts and worker/src/dev.ts; each table's SQL only in its owning module ^tools-ownership who:claude needs:ts,ci after:tools-survey done:2026-12-21
  docs/checks.md: the table rule flagged ^dev-tables and nothing else; head is clean. One generated no-restricted-syntax rule per file, matching table names only after FROM, INTO, UPDATE, TABLE or JOIN; tests included. Prototype: scripts/survey/eslint.ownership.mjs.
  Done as two local ESLint rules (todospace/table-owner, todospace/route-owner) in scripts/eslint/rules.mjs, configured in eslint.config.mjs (TABLE_OWNERS, ROUTE_FILES) and tested with RuleTester in scripts/test. Custom rules rather than generated no-restricted-syntax, since flat config lets a later no-restricted-syntax replace an earlier one. The table rule also covers worker/test. Clean on the current code; probes in dev.ts and ops/types.ts were flagged.
- [x] A check that every path named in the ESLint, dependency-cruiser and Wrangler configs exists ^tools-dead-refs who:claude needs:ci after:tools-survey done:2026-12-21
  docs/checks.md: flagged ^ui-fetch-rule; knip did not (it reads no lint config) and moves to ^release-checks. Skip global ignores of build output and planned folders. Prototype: scripts/survey/config-paths.mjs.
  Done as scripts/src/dead-refs.ts, the first check in the new @todospace/scripts package; pnpm run check:repo runs it and check:arch includes it, so CI does too. It reads every files/ignores glob and path-valued rule option in eslint.config.mjs, every path regex in .dependency-cruiser.cjs, and path keys in worker/wrangler.jsonc. Build output under .gitignore passes; install paths must exist. Folders named before they exist are listed in PLANNED with the task that creates them (worker/src/vendor: ^dba), and the exemption fails once that task closes or the folder appears. It found one live dead reference: wrangler.jsonc's $schema pointed at a root node_modules/wrangler that pnpm never makes; now fixed.
- [x] Redocly lint of the generated OpenAPI document in CI ^tools-contract who:claude needs:ci after:tools-survey done:2026-12-21
  docs/checks.md: cheap proof the published document is valid (2 warnings today: licence identifier, no 4xx response). Spectral fails to start under Node 22. Turn Redocly's telemetry off. The client-to-REST round trip is already a test (worker/test/http.test.ts).
  Done as scripts/src/contract.ts, run by check:repo and so in CI. It lints the document openApi(OPERATIONS) generates with @redocly/openapi-core's recommended rules, in process: no CLI, so no telemetry. Warnings fail too. Both warnings are fixed: the licence has identifier MIT, and each operation lists 4XX and 5XX error responses generated from errors.json (they replace the bare default). The check's server URL is a .test host, since Redocly warns on example.com.
- [x] Schemathesis against local mode before each release ^tools-fuzz who:claude needs:tests,ci after:tools-survey,report done:2026-12-21
  docs/checks.md: nothing to find while only whoami exists; worth it once phase 1 adds writes. A pinned virtualenv against `wrangler dev` with a LocalDev credential.
  pnpm run fuzz (scripts/src/fuzz.ts): Schemathesis 4.36.4 from a hash-pinned virtualenv (scripts/fuzz/requirements.txt, in .cache/fuzz-venv, rebuilt when the pins change) against a fresh wrangler dev on a free port with throwaway state and a LocalDev credential; all checks, 100 examples per operation, a request timeout above ask_for_work's longest wait; extra options after --. Not in CI: about a minute, and docs/checks.md puts it before each release (^release-checks). Its first runs found four problems, all fixed with tests: a malformed Idempotency-Key was accepted on a dry run (now checked on every write); report_done refused requests its schema allowed, since which fields go with which outcome lived in the handler (now s.tagged: one flat object with a oneOf variant per outcome, which the validator, OpenAPI and the handler's types share); an unknown task reference answered 422 though no schema can know ids (now 404 not_found); and string lengths counted UTF-16 units and patterns weren't Unicode-aware (now characters, and the u flag). A probe reintroducing the dry-run bug fails the run. LOCALDEV_SCHEME moved to spec so the script and the Worker share it. Not yet: the stateful phase, which needs OpenAPI links from response schemas.
- [x] Answer 405 for an unsupported method on a known path ^method-405 who:claude needs:ts,tests after:tools-survey done:2026-12-21
  Found by Schemathesis in the survey: TRACE /v1/me answers 404 not_found. Answer 405 with an Allow header, from the operation list.
  Done: a new error code method_not_allowed (405) in spec/errors.json, and routesOf() in spec/src/wire.ts, which gives each operation path its methods plus HEAD wherever GET is. After the operations, http.ts registers one catch-all per path that answers 405 with an Allow header and the same list in error.allow. Unknown paths still answer 404 no_route. OpenAPI's 4XX entry names the new code automatically. Tested in spec (routesOf) and worker/test/http.test.ts (PUT, DELETE and HEAD on the sample operations); the tests fail without the routes. Checked live with wrangler dev: TRACE, DELETE and OPTIONS on /v1/me answer 405 with Allow: GET, HEAD.
- [x] A ratchet on type assertions and accepted repeats ^tools-ratchet who:claude needs:ci after:tools-ts-strict,tools-dup done:2026-12-21
  For what can't be zero yet: counts kept in the repository, and CI fails when one rises. Measure assertions from the AST (scripts/survey/casts.mjs: 28 `as` and 10 `!` at head); type-coverage does not tell the baseline and head apart.
  Done as scripts/src/ratchet.ts, run by check:repo, with the counts in scripts/ratchet.json: 15 type assertions, 10 non-null assertions, 7 suppression comments, 1 accepted repeat, 1 accepted coincidence, measured from the AST of the product sources. A rise fails and lists every instance; a fall fails until the file is lowered, so gains are kept. Probed with a new cast and a stale count. docs/checks.md has an As adopted section; AGENTS.md describes the scripts package, check:repo and the exceptions files; the scripts/survey prototypes are removed (kept in git history at f71a918).
- [x] Release checklist with the slow checks and an architecture review before each release ^release-checks who:claude needs:docs,ci after:tools-fuzz,tools-dead-refs,tools-dup done:2026-12-21
  There is no release process yet. Write docs/release.md: `pnpm check`, Schemathesis, knip (configured with test entries), the ratchet lists, and a review of new duplication and boundary exceptions since the last release. The owner runs it.
  docs/release.md is the checklist the owner runs: start clean; pnpm run release:check (pnpm check, then knip, then pnpm run fuzz, then pnpm run release:review, stopping at the first failure; about 100 s); review the exceptions; review the architecture with the questions from the original review; checks that arrive later (MCP clients, staging); tag release-YYYY-MM-DD. knip runs with its defaults (its Vitest plugin takes tests as entries; worker/vitest.config.ts now resolves paths from its own location) and is clean: 32 exports only their own file used are no longer exported, isProduction is deleted, the root's vitest and the UI's unused @preact/signals are removed (^ui-basic notes it), and the fuzz run calls the worker package's migrate:local and serve scripts instead of wrangler. scripts/src/review.ts lists what changed since the latest release-* tag in scripts/ratchet.json, scripts/accepted.json, suppression comments, and the boundary configuration; its pure parts are tested.

## Tech debt

From a review on 2026-12-21: promises the code makes and does not keep, gaps earlier tasks left, and
copies. Do these before new features.

- [x] Organization writes are exactly-once: keep the reply to an Idempotency-Key in the object's own transaction ^org-exactly-once who:claude needs:ts,tests after:report done:2026-12-21
  worker/src/idempotency.ts promises this for phase 1, but the reply is still kept in D1 after the object commits: two identical requests at once both run, and a crash between the two loses the reply, so a retry creates the tasks again.
  Done: worker/src/org/replies.ts keeps the reply in a new replies table, in the transaction that does the write; the runner passes the key and request hash along for operations the organization serves and leaves D1 to the rest. What a key promises is written once (worker/src/replay.ts). An ask that found nothing is not kept, since it changed nothing. Checked: four identical report_needed calls at once make one task, a reused key is refused, dry runs and refusals are not kept (dropping the lookup fails three tests); the query-plan test sends keys, so the new queries are covered. Not covered: two identical create_organization or invite_member calls at the same moment can still both run (D1).
- [x] Kept replies are deleted once they are too old to replay ^idempotency-expiry who:claude needs:ts,tests after:org-exactly-once done:2026-12-21
  Nothing deletes from the idempotency table: rows (invite_member's replies include codes in the clear) stay forever, though ^directory says 24 hours.
  Done: both stores delete replies past a day whenever they keep a new one, along an index. So a row can outlive the day until the next keyed write, but is never replayed. Tested in worker/test/http.test.ts and test/org/report.test.ts.
- [x] An expired lease is not held: ask_for_work must not resume one before the alarm runs ^expired-held who:claude needs:ts,tests after:ask done:2026-12-21
  heldBy ignores expires_at, so with a late alarm a worker at its limit is given back a lease whose every call is refused.
  Done: heldBy takes the time and leaves out leases past it, for ask_for_work and list_my_leases. Tested in worker/test/org/work.test.ts at the expiry and a millisecond before.
- [x] Removing a member, or taking away the roles that let them work, revokes their leases at once ^revoke-leases who:claude needs:ts,tests after:members-admin,expired-held done:2026-12-21
  Left by ^members-admin. A long poll the member already has open must end too, or it could be given the reopened task.
  Done: remove_member, and set_member_roles when no role left gives work:ask, call the organization's object, which revokes the member's leases (attempt outcome revoked, a lease.revoked event, no backoff) and ends the long polls they have open. The directory changes first; if the object cannot be reached the failure is logged and the leases lapse as before. rolesGive (spec) replaces two copies of the role check. Tested in worker/test/directory.test.ts; letting an open poll carry on hands the removed member the task again, and the test catches it.
- [x] The client retries what is safe to repeat, and makes the Idempotency-Key itself ^client-retry who:claude needs:ts,tests after:org-exactly-once done:2026-12-21
  Keys exist so a retry does not repeat the work, but nothing retries: the website makes a new key per click (11 places), and `todospace work` sends none, so one dropped connection loses a finished task's report.
  Done: spec's createClient sends a call again (after 250 ms, then 1 s; retryDelays_ms changes it) when the connection drops or the answer is 502, 503 or 504. Each write carries an Idempotency-Key the client makes once per call, unless the caller gives one; heartbeat is marked repeatable and needs none, nor do dry runs. The website, the CLI and `todospace work` get this from the client, so the website's own keys are gone. Tested in spec/test/client.test.ts, and in cli/test/commands.test.ts with a report whose connection drops. The keys last one call: clicking a button again after a failure is a new request.
- [x] The CLI refuses flags and arguments it does not know ^cli-strict-flags who:claude needs:ts,tests after:cli done:2026-12-21
  `todospace work --capability ts` ignores the typo, `--wait-s soon` means 0, and operation commands ignore stray arguments.
  Done: `todospace work` refuses flags it does not know, stray arguments and an ask its schema does not allow (so --wait-s above the limit is refused, not lowered); operation commands refuse stray arguments. Exit 2, before anything is sent. Tested in cli/test/commands.test.ts.
- [x] One harness for the organization's tests ^test-harness who:claude needs:tests after:org-exactly-once done:2026-12-21
  worker/test/org has five copies of the object lookup and four of inOrg, newOrg or the operation input type.
  Done: worker/test/org/harness.ts has the object lookup, inOrg, the operation input type, and calls that check their replies (from replies.ts, now gone); the seven org tests use it, with nothing tested less.
- [x] One copy of small helpers, and docs that describe today ^small-copies who:claude needs:ts,docs after:client-retry done:2026-12-21
  ISO times (four ways), LEASE_LOST, a refusal's problems as text (CLI and website), the website's try-and-say blocks. README says nothing is built yet; this file's phase line is out of date.
  Done: worker/src/time.ts for ISO times; isLeaseLost and explain in spec's client, which the CLI and website both use (the CLI no longer prints a refusal's problems twice); attempt in ui/src/forms.ts for the website's try-and-say blocks. README, AGENTS.md and this file's phase line describe today.

From a second review on 2026-12-21, after the first was done:

- [x] Input that cannot mean anything is refused: impossible times, capability names the signature mangles, ask queues no task can be in ^real-values who:claude needs:ts,tests after:small-copies done:2026-12-21
  `2026-99-99T99:99:99Z` passes s.time and is stored as no time at all; a need of " " vanishes, so anyone gets the task, and "a,b" becomes two needs; ask_for_work takes any text as a queue, so a misspelled one waits forever.
  Done: s.time refuses a moment that does not exist (30 February included, which Date.parse moves to March); CAPABILITY_NAME refuses commas and surrounding space; ask_for_work's queues are queue names; titles and organization names need more than spaces. list_tasks says what its after is. Tested in spec/test/schema.test.ts, spec/test/operations.test.ts and worker/test/org/work.test.ts.
- [x] Directory writes are exactly-once too: the reply to an Idempotency-Key is kept in the D1 transaction that does the write ^directory-exactly-once who:claude needs:ts,tests after:org-exactly-once done:2026-12-21
  Left by ^org-exactly-once: two identical create_organization or invite_member calls at the same moment both run, and a crash between the write and its reply loses the reply.
  Done: the Worker's own operations write through ctx.write (worker/src/idempotency.ts), one D1 transaction that also keeps the reply, if the last statement changed something. A request that loses the race is undone and answers with the winner's reply, and a keyed write that skips ctx.write is an error, so a later operation cannot forget it. accept_invitation also no longer fails when the same person accepts twice in one millisecond. Tested in worker/test/http.test.ts (two calls held until both are about to write; without the winner's reply, one fails) and worker/test/directory.test.ts (four identical calls at once, which do not always race; a lost reply to remove_member; a refusal keeps nothing). A replayed remove_member or set_member_roles does not take leases back again: if the first call died in between, they lapse.
- [x] The organization's object does no needless work: its alarm is written only when it must change, and long polls run again only when work may have become ready ^quiet-object who:claude needs:ts,tests after:ask done:2026-12-21
  Every call, reads included, writes the alarm (a billed write) and runs every waiting ask again, each reading every ready task; the manager page does this every 15 s.
  Done: an alarm early enough for the next expiry is left alone, so a lease's heartbeats cost no alarm writes; when it runs with nothing due it sets the next. Waiting asks look again only after an event that can make work ready: each event type says whether it can (READIES in worker/src/org/db.ts, which a new type must join to compile). Reads, heartbeats, dry runs and new leases no longer wake them. Tested in worker/test/org/leases.test.ts and work.test.ts.
- [x] `todospace work` survives long runs and short outages ^work-loop who:claude needs:ts,tests after:cli-strict-flags done:2026-12-21
  Each wait leaves a listener on the stop signal, and one ask that gets no answer (a deployment) ends the worker for good.
  Done: a wait takes its listener off the signal. Once an ask has been answered, one that is not (no connection, a 5xx or a 429: isPassing in spec's client) is asked again after 30 s; a refusal, or never being answered, still stops it, as does --once. Found on the way and fixed: a task whose command cannot start is given back instead of held until its lease lapses, as is one that arrives after Ctrl-C; and a character split between two chunks of the command's output stays whole. Tested in cli/test/commands.test.ts (fake timers) and, with real commands, in e2e/tests/cli.spec.ts.
- [x] One copy of each rule in the organization's code ^org-copies who:claude needs:ts after:real-values,quiet-object done:2026-12-21
  report_done repeats the ready rule in SQL, insertTasks keeps parallel arrays, row types are widened by hand in five places, expireLeases looks each lease up twice, and http.ts catches what app.onError already does.
  Done: report_done asks taskView whether the first part is ready; insertTasks is split into identifying, inserting and joining a parent, over one list of rows; row types are types OrgDb reads without widening; expired answers the leases themselves; the REST routes throw to app.onError. Behaviour is unchanged, and so are the tests, but for reading ids from what expired answers.
- [x] One copy of the website's page parts, and pages shown to those whose roles can use them ^ui-copies who:claude needs:ts,tests after:small-copies done:2026-12-21
  Five copies of the message a page says; a manager is shown the Work page, where every call is refused.
  Done: useMessage (ui/src/parts.tsx) replaces the five copies. Each page names the scope its calls need (PAGES in ui/src/route.ts); the links, the home page and typed paths show only the pages your roles can use. A kept session that does not resume now says why instead of only showing the sign-in form. Tested in e2e/tests/sign-in.spec.ts.
- [x] The instructions name only code that exists ^stale-names who:claude needs:docs,ci after:tools-dead-refs done:2026-12-21
  AGENTS.md tells readers to use isProduction, which ^release-checks deleted; dead-refs checks paths, not names.
  Done: AGENTS.md no longer names isProduction. dead-refs now also checks the files that AGENTS.md, README.md, docs/release.md and code comments name, and the code names AGENTS.md and the others put in code marks. Tested in scripts/test/dead-refs.test.ts; docs/checks.md records it.

From a third review on 2026-12-22, after ^mcp and ^dba:

- [x] Fields are only an object's own: input named `__proto__` or `constructor` is refused ^own-keys who:claude needs:ts,tests,ci after:real-values done:2026-12-22
  validate looks a field up through the prototype, so `constructor` passes as a known field, and what is under `__proto__` reaches the handler unchecked (an invitation that lasts 11,000 years). The CLI ignores --constructor. ^mcp fixed one case of this; a lint rule should find the rest.
  Done: fieldOf (spec/src/schema.ts) is the one way to look up a field by a caller's name; validate, the REST reader and the CLI use it, and validate and the REST reader no longer build objects by assignment, so `__proto__` is one more unknown field. A lint rule refuses `in` with a name that is not a literal; it cannot see the same mistake made by indexing (docs/checks.md). Tested in spec/test/schema.test.ts, worker/test/http.test.ts (body and query) and cli/test/commands.test.ts.
- [x] Private hosts are told by address, not by how a name starts ^private-hosts who:claude needs:ts,tests after:dba done:2026-12-22
  isPrivateHost refuses fcbarcelona.com and 10.example.com, and allows [::], [fe90::1] and [::ffff:10.0.0.1].
  Done: isPrivateHost reads IPv4 and IPv6 addresses (IPv4 written as IPv6 too) and compares ranges; names are private only by their last part. Tested in worker/test/providers.test.ts on hostnames as the URL parser writes them.
- [x] A revocation takes back a person's leases exactly when they are left with no way in ^session-leases who:claude needs:ts,tests after:dba done:2026-12-22
  Revoking a person's one device credential takes back what they hold in a browser still signed in with another; revoking the credential a browser signed in with ends the session but leaves its leases. If the call dies half way, DBA's retry finds no credential and gives nothing back.
  Done: a revocation ends the credential's sessions, then takes back the leases of whoever it called as or signed in, unless they have another credential that works or, for a person, another browser signed in (indexed by worker/migrations/0007_sessions_by_account.sql). What it finds stays, expired, so DBA's retry finishes what a first attempt left. Tested in worker/test/dba.test.ts.
- [x] `todospace work --dba <profile>` works, as its environment variable does ^work-dba who:claude needs:ts,tests after:dba,cli-strict-flags done:2026-12-22
  `todospace work` and `todospace mcp` each list the flags that say whom to call; work's list was not updated.
  Done: CONNECTION_FLAGS and CONNECTION_USAGE (cli/src/call.ts) say it once for both commands. Tested in cli/test/credentials.test.ts.
- [x] One copy of what the MCP server looks up, and no source only tests use ^mcp-copies who:claude needs:ts,tests after:mcp done:2026-12-22
  server.ts asks for the caller's organizations in three places and finds a resource's operation in two; directory.ts keeps addMember for tests alone; dba-local.ts has accountOf beside accountFor; an hour is written five ways.
  Done: organizationsOf and readerOf in worker/src/mcp/server.ts; HOUR_MS and DAY_MS in worker/src/time.ts; one account helper in the stand-in; addMember is gone, and tests join by invitation (worker/test/members.ts). Behaviour is unchanged. knip --production lists what only tests use: what it still names is exported so that a test can check it, not written for one.

## Phase 1. Core queue

- [x] OrgDO with its SQLite schema: tasks, edges, leases, attempts, events, alerts, policies ^schema who:claude needs:ts after:oplist,sql-closed-sets done:2026-12-21
  PLAN §2 and §6.1. Every closed set declared once in spec, with a test against SQL CHECK constraints.
  Done: spec/src/tasks.ts declares the work model's closed sets (task states, attempt outcomes, edge kinds, value curves, failure classes, evidence kinds, alert states and severities, policy kinds, event types, id prefixes). worker/src/org/schema.ts holds the OrgDO's migrations, applied once at start in worker/src/durable/organization.ts (bound as ORG; rendered instances carry it, checked by wrangler deploy --dry-run). Tables: organization, tasks, edges, leases (live only, one per task), attempts (one per lease, with any late report), events, alerts, policies. CHECKs on the stable sets are tested against spec in closed-sets.test.ts; event types are typed but not CHECKed, since they grow and a CHECK changes only by rebuilding the log. Boundaries: only worker/src/org/ (and the schema test) may name these tables (table-owner now takes folders), other Worker code reaches org code only through its Durable Object, and org code imports no HTTP, runner, auth or providers (dependency-cruiser). No membership check yet: ^directory adds it.
- [x] Directory in D1: organizations, memberships, invitations ^directory who:claude needs:ts after:schema,q-directory done:2026-12-21
  Organization operations take an organization id with no membership check until this task (^schema onward); add not_a_member and forbidden_queue here.
  Done: worker/migrations/0003_organizations.sql (organizations, memberships with sorted roles and kind, invitations keyed by the code's SHA-256), owned by worker/src/directory.ts (table-owner). Operations create_organization, list_my_organizations, invite_member (single-use inv_ code, 1 to 720 hours, default 168), accept_invitation and list_members, with reply schemas and OpenAPI links. Operations marked runsIn: "organization" (checked: each has the organization path param) go through requireMember in the runner after validation: not_a_member (403) for a stranger or an unknown organization, dry runs included, and forbidden with reason role_lacks_scope when no role gives the scope (the role half of PLAN §7's intersection; the DBA-grant half stays with ^roles). A used, expired or unknown code is not_found (invitation_unknown); accepting into an organization you already belong to is conflict (already_member) and leaves the code unused. Website: sign in with a name, then choose, make or join an organization (ui/src/organizations.tsx); owners get a Members page that makes codes (ui/src/members.tsx). Checked: worker/test/directory.test.ts (5), every app-level org test now joins through withMembers, 10 e2e tests (2 new: make, switch and sign out; invite through the page and join once), and fuzz with an organization the fuzz principal owns (pinned path.organization; 1904 + 694 cases, no issues; the stateful pass follows create_organization and invite_member links). Not yet: forbidden_queue waits for queue grants (PLAN §5.8, ^queue-grants); removing members and changing roles (since done, ^members-admin); the idempotency table keeps invite_member's reply, code included, for its 24 hours.
- [x] Owners remove members, change roles, and revoke unused invitations ^members-admin who:claude needs:ts after:directory done:2026-12-21
  PLAN §7. Keep at least one owner; a removed member's leases are released. Step-up once ^dba lands.
  Done: operations list_invitations, revoke_invitation, set_member_roles and remove_member (admin:members). Invitations have an id (ivt_<ULID>, worker/migrations/0004_invitation_ids.sql) that owners list and revoke by; codes are never listed, and a revoked one expires at once. Changing roles or removing is one conditional statement that refuses to leave the organization without an owner (conflict, reason last_owner), so two owners demoting each other at once cannot both succeed; an unknown member is not_found (no_such_member). The Members page edits roles in place, revokes open codes, and removes after a second click. Checked: 5 new tests in worker/test/directory.test.ts (dropping the guard fails "always leave the organization an owner"), 1 new e2e test, and the fuzz (2173 + 652 cases, no issues). Not yet: a removed member's leases are not released at once, but lapse when they expire, since every call the member makes is refused (releasing them needs a call into the organization's Durable Object); step-up waits for ^dba.
- [x] Queue grants and intake rules; refuse other queues with forbidden_queue ^queue-grants who:claude needs:ts after:directory done:2026-12-22
  PLAN §5.8 and §7 (queue:<org>/<name> resources).
  Owner decision 2026-12-22: a limit covers asking and reporting, not reading.
  Done: a membership has queues, null for every one (worker/migrations/0005_member_queues.sql), set in invite_member or with the new set_member_queues, and shown in list_members, list_invitations and list_my_organizations. The runner passes them with the call; the organization's object refuses ask_for_work naming another queue, never gives a task from one, and refuses report_needed and a decomposition's parts in one (forbidden_queue, 403). Limiting a member takes back the leases they hold elsewhere and ends their open long polls. The Members page sets the limit, and the Work page says it. Tested in worker/test/directory.test.ts and e2e/tests/sign-in.spec.ts. Left to other tasks: intake rules (^rules) and DBA's queue resources (^roles).
- [x] Readiness: unmet-dependency counts, cycle refusal, parts inherit dependencies ^readiness who:claude needs:ts,tests after:schema done:2026-12-21
  PLAN §5.2. Vectors in spec/vectors/readiness.json.
  Done: the definition is pure, in worker/src/analysis/readiness.ts (readiness: unmet counts, ready/blocked/later views, rollups; findCycle over prerequisites, inherited prerequisites and decomposed-to-part waits, expanding an edge added to a parent to its parts). It is checked against spec/vectors/readiness.json (6 readiness cases, 6 cycle cases; a cycle vector says only whether adding is cyclic, and the test checks any reported path is a real one). The OrgDO keeps the counts incrementally in worker/src/org/graph.ts: insertTasks (keys or ids, parts only under a decomposed task, inherited edges copied as rows marked via, cycles refused and rolled back), finishTask (done or cancelled satisfy; waiters decremented; parents roll up), decompose. checkGraph is the nightly full check (PLAN §5.0); a 120-step random history agrees with it, and dropping the waiter update fails three tests. A dependency-cruiser rule keeps analysis/ pure.
- [x] Leases with fences, heartbeats and expiry by DO alarm ^leases who:claude needs:ts,tests after:schema done:2026-12-21
  PLAN §5.6. Vectors for stale-fence refusal and expiry.
  Pure terms, refusals and backoff in worker/src/analysis/leases.ts (vectors in spec/vectors/leases.json); the object's side in worker/src/org/leases.ts; heartbeat and release operations forward to the OrgDO, which replies in JSON text and sets its alarm for the next expiry after each call. Tests in worker/test/org/, which now owns the organization's tables with worker/src/org/.
- [x] ask_for_work with its closed set of outcomes, WIP limits and resuming held leases ^ask who:claude needs:ts,tests after:readiness,leases,typed-ctx,wire done:2026-12-21
  PLAN §3.1 and §5.7. Long-poll with wait_s.
  The choice is pure, in worker/src/analysis/assign.ts (vectors in spec/vectors/assign.json): past available_until, outside_availability; at the WIP limit, the lease held longest comes back (resumed); otherwise the most important, then oldest, ready task in the asked queues whose needs are offered and whose p50 fits max_effort_h; otherwise no_matching_capability or no_ready_work, with retry_after_s up to when the next task it could do becomes ready. The organization's wip policy (per_worker 1, capped at per_worker_max 4) sets the limit with the ask's max_tasks. Long poll: a handler may answer Waiting, and the OrgDO holds the call up to wait_s (25 at most), running it again after any change it commits, its alarm, or retry_after_s. Scoring (^scoring), granted capabilities (^capabilities), wake topics (PLAN §8.6; no task yet) and per-queue or per-organization WIP limits come later; wip_limit_reached, organization_paused and rate_limited are declared but not yet answered.
- [x] report_done (done, decomposed, failed) and report_needed, idempotent ^report who:claude needs:ts,tests after:ask done:2026-12-21
  PLAN §3.3 and §3.4. Decomposition is atomic; parts may keep the first lease.
  report_done and report_needed in worker/src/org/report.ts, with the new-task schema declared once in spec (NEW_TASK, used for report_needed's tasks and report_done's parts). done finishes the task and frees what waited; decomposed creates the parts atomically (each inherits the task's queue, needs and importance unless it gives its own) and, with keep_first, leases the first part if it is ready; failed keeps the failure and reopens the task after the backoff. A late report (ended lease or stale fence) from the worker that ran the attempt is refused with lease_lost and kept on the attempt (late_report_json, a report.late event): handlers can answer Kept, a refusal whose writes commit. Fields for another outcome are refused. Both accept dry_run; retries with an Idempotency-Key get the first reply (tested through the app). Not yet: Tasklines text input (^tasklines-bridge), duplicate detection (PLAN §5.9), queue grants and intake rules (PLAN §5.8).
- [x] Indexes: ready by capability signature, state, queue, parent, worker, due, tags, FTS5 ^indexes who:claude needs:ts after:schema done:2026-12-21
  PLAN §5.1.
  Done for the queries that exist, with a check that keeps it so: worker/test/org/query-plans.test.ts runs every organization operation (each outcome, filter, late report and expiry) through a recording database and fails on any full table scan not listed with its reason (one-row organization, counts by state, every live lease, an unfiltered page along the primary key), or a sort of every match behind a LIMIT. It found the open-view counts reading every task (now only open ones) and list_tasks by queue scanning; a third migration adds (state, id) and (queue, id), dropping (state), which the first covers. ask_for_work names its partial index of ready tasks, which the planner skipped without statistics. A probe undoing the count fix fails the test. The rest of PLAN §5.1 waits for the queries that use it: the probe by capability signature for ^scoring, and due, tags, reporter and FTS5 for ^search.
- [x] CLI generated from the operation list, with `todospace work -- <command>` ^cli who:claude needs:ts after:report done:2026-12-21
  PLAN §8.4.
  Done: every operation is a command, by its name with dashes or underscores or a short alias (ask, done, report, leases, tasks, outstanding, orgs). Its input fields are flags, read as its schema says (lists comma-separated; objects and lists of objects as JSON; --input for the whole input) and validated before anything is sent, with --json, --dry-run and --idempotency-key; todospace help <operation> lists them from the schema. TODOSPACE_URL, TODOSPACE_AS (local mode's name) and TODOSPACE_ORG fill in the instance, caller and organization. `todospace work -- <command>` asks (long polls), runs the command with the task as JSON on stdin and in TODOSPACE_TASK (with _ID and _TITLE), heartbeats every heartbeat_every_s, stops the command if the lease is lost, and reports by exit code (WORK_EXIT in spec: 0 done, 3 decomposed into the parts on stdout, else failed); Ctrl-C asks for no more and gives back an unfinished task. The parts format moved from the website to spec/src/text.ts so both read it alike. The client gained send() for operations known only at run time. One flag parser now serves the instance commands too. Checked: 9 unit tests against a stand-in server (cli/test/commands.test.ts, including a lost lease) and 2 e2e tests running the real CLI against wrangler dev (done, decomposed, nothing ready). Not yet: DBA sign-in (^dba), `todospace mcp` (^mcp), import and export (^tasklines-bridge).

## Phase 2. Surfaces

- [x] Custom MCP server at /mcp: tools filtered by permission, resources, prompts, SSE streaming for waits and notifications ^mcp who:claude needs:ts after:report,q-mcp done:2026-12-22
  PLAN §8.3. Conformance test against the MCP spec's examples; check with real clients.
  Done: worker/src/mcp/ serves the operation list as tools through the operation runner, for the stateless protocol of 2026-07-28 and for clients that open with initialize (2025-11-25, 2025-06-18), keeping nothing between requests. spec/src/mcp.ts turns an operation into a tool (no oneOf at the top of an input schema, which model APIs refuse: report_done's outcomes are told in words) and holds the resources, prompts and wire rules. A new operation, get_task, answers the task resource. ask_for_work with wait_s answers on a stream, with progress; subscriptions/listen, which replaced the GET stream the plan had, says when a watched summary or task changes. todospace mcp is the stdio bridge.
  Found while checking against wrangler dev: a client that hung up while waiting was left holding a lease, because a stream learns that no one is there only from the second write after they leave. The server now writes twice before it hands over a held answer, and operations declare what undoes them (undo). A method named toString was looked up on Object's prototype.
  Checked: 19 Worker tests, 10 in spec, 6 for the bridge, and 2 end to end (the bridge, and a real hang-up). The MCP project's conformance suite (0.2.0; pnpm run conformance, now part of release:check) fails nothing that is ours in either generation; the rest need its own test fixtures or features not offered, each excused with its reason in scripts/src/mcp-conformance.ts. Real clients in local mode: Claude Code 2.1 connects over HTTP, the MCP Inspector calls a tool, and the official TypeScript SDKs (1.32.3, and 2.6.0 in both generations) list, call, wait with progress and read. Not checked: Claude Desktop, and a model working through the prompts (docs/release.md, step 5).
  Not yet: the alerts resource (^detectors), OAuth sign-in (^dba), waits longer than 25 s (^mcp-tasks).
- [ ] MCP tasks extension: let ask_for_work wait longer than one call, where the client supports it ^mcp-tasks who:claude needs:ts after:mcp
  PLAN §8.3. io.modelcontextprotocol/tasks (tasks/get, tasks/update). The conformance suite has scenarios for it, excused until then in scripts/src/mcp-conformance.ts.
- [x] Website: worker console and a basic manager view ^ui-basic who:claude needs:ts after:report done:2026-12-21
  PLAN §8.1.
  Add @preact/signals back to ui/package.json when the UI first uses it: ^release-checks removed it as unused (knip).
  Done: the worker console and a basic manager view, as a Preact SPA with signals that calls only operations, through spec's client. Three read operations were added for it: list_my_leases (work:ask), list_tasks (filters by state, open view and queue; newest first, paged by id) and get_outstanding (tasks by state, open tasks by view and queue, live leases). spec/src/replies.ts declares every operation's reply: the Worker's handlers are typed to return them and the client's call() returns them, and Exactly makes a missing operation fail to compile. ULIDs are now monotonic within a millisecond, so newest-first is exact. Sign-in is LocalDev: a name and an organization, kept in the browser and checked with whoami, with a plain message when the server is not in local mode. ui/src/work.tsx asks for work (queues, capabilities, a WIP limit, an optional long poll), shows your leases with heartbeats while the page is open, reports done, decomposed (parts one per line: [key] Title after: key) or failed, gives a lease back, and reports new work. ui/src/manage.tsx shows open tasks by view, all tasks by state, queues, who holds what, and the task list with filters, refreshing every 15 s. Pure helpers in ui/src/forms.ts, tested with Vitest. Checked in Chromium against wrangler dev: the whole flow, refusals, a 422, and heartbeats on a fake clock. The literal scanner now skips JSX attributes whose values are HTML vocabulary (class, type, role, aria-*). Not yet: the Tasklines paste box (^tasklines-bridge), the task page and dashboards (^outstanding), reply schemas (^reply-schemas), end-to-end tests (^e2e).
- [ ] WebMCP registration for operations marked webmcp ^webmcp who:claude needs:ts after:ui-basic
- [x] TypeScript SDK with a worker() loop helper ^sdk-ts who:claude needs:ts after:report done:2026-12-22
  Done: worker() in spec/src/worker.ts, beside the client: it asks, does each task with the function it is given, heartbeats, aborts the function's signal if the lease is lost, and reports what it returns (done, decomposed, failed, or give_back). A function that throws reports the task failed, so the backoff applies; an outage is waited out; a refused ask is thrown. It is the loop `todospace work` had, moved, so there is one copy. Changed on the way: a task given back or that could not be reported is not asked for again at once, and a release says why. README shows it. Tested in spec/test/worker.test.ts (fake timers), and through the CLI in cli/test/commands.test.ts and e2e/tests/cli.spec.ts. Not yet: published to npm, which needs the owner to choose a name and an account.
- [x] Playwright end-to-end tests against wrangler dev ^e2e who:claude needs:tests after:ui-basic done:2026-12-21
  Done: a new e2e workspace package (@playwright/test 1.63.0) runs the website in Chromium against a fresh local-mode wrangler dev, started by its global setup through scripts/src/local-worker.ts, which the fuzz run now uses too (one copy of build, throwaway state, free port, migrate, serve, wait for /health, and stopping the server's process group, now also on SIGINT and SIGTERM). Nine tests, each in its own organization, with work set up through spec's client as an agent would: sign-in (a bad organization id, a name local mode refuses, the session and page kept across a reload, sign-out); the console reporting work, asking, and reporting done, decomposed (keeping the first part; the rest blocked), failed, and giving a task back; capabilities, and a second worker not given a leased task; a refused report's message; and the manager view's counts, queues, lease holders and filtered task list. About 10 s. A probe changing the done message fails its test. `pnpm run e2e` (Playwright options follow); CI installs Chromium and runs it after the tests; release:check runs it after knip. Linted with the typed rules (floating promises catch a missing await).
- [x] Reply schemas: each operation's reply declared with s.* in spec ^reply-schemas who:claude needs:ts after:ui-basic done:2026-12-21
  spec/src/replies.ts types every reply, so the Worker and the client agree at compile time, but nothing checks replies at run time and OpenAPI publishes none. Declare them as schemas, infer the types from them, publish them with OpenAPI links, and turn on Schemathesis's response checks and stateful phase.
  Done: every operation has a reply schema (spec/src/replies.ts; shared id and name fields in spec/src/fields.ts), and its reply type is inferred from it, so ReplyOf, the handlers' return types (HandlersFor, for any operation list) and the client's call() follow the schema; a reply that is not JSON does not compile. New builders: s.lit, s.nullable (oneOf with type null, which the validator now knows) and s.keyed (an object over a closed set's values). The runner checks every reply in every environment: one its schema does not allow is never sent (500 internal, reason reply_invalid); tested with a sample operation, and the org tests now check the replies they read straight from the Durable Object. OpenAPI publishes each reply as the 200 response and its links: an operation's links name the fields of another operation's input and the JSON pointer in the reply each comes from (checkOperations checks both exist); shared path parameters pass from the request. Links: ask_for_work to heartbeat, release and report_done; report_needed to ask_for_work. pnpm run fuzz now runs two passes: examples, coverage and fuzzing, then the stateful phase with scripts/fuzz/stateful.toml pinning ask_for_work's wait_s to 0 (a chain of long polls took over ten minutes). Both pass, with every reply checked (1572 cases, then 172 scenarios covering all 4 links); Redocly and knip are clean. Not yet: the client does not check replies at run time.

## Phase 3. Identity, money and first deployment

- [x] DBA audience file, action catalog, vendored verifier, revocation webhook, a stub DBA issuer for local mode ^dba who:claude needs:ts after:report done:2026-12-22
  PLAN §7. For MCP clients too: a 401 from /mcp names the protected-resource metadata in WWW-Authenticate, and subscriptions/listen, which can last an hour, must notice a revoked credential (it now rechecks membership only).
  Done: every surface accepts devicebasedauth.org credentials (device credentials with DPoP, bearer tokens, MCP connector tokens), verified offline by @devicebasedauth/verify 0.3.0, pinned from npm rather than vendored since npm now matches the source. worker/src/providers/dba.ts is the adapter; dba-local.ts stands in for the issuer under /dev/dba in local mode. A person is their account and an agent its own device, so agents on one account hold separate leases while organizations know them by the account (principal.id and principal.member). Browsers sign in with OpenID Connect and PKCE and get a week's session in an HttpOnly cookie, which counts only with a header other sites' pages can't send; the website offers it beside local mode's name, told how by the new operation get_sign_in. The setup file is /.well-known/dba-audience.json, its catalog generated from the scopes. A 401 names the MCP server's protected-resource metadata. POST /hooks/dba takes the credentials.revoked event: the credential is refused at once, its sessions end, and its worker's leases are open again (removing a member does the same for all their agents); without the event, the status list says so within 60 s. An open subscriptions/listen stops too. The CLI signs calls through the dba CLI (--dba, TODOSPACE_DBA) or sends TODOSPACE_TOKEN.
  Found on the way: an unknown path under /.well-known/ answered 500 in a deployment, because the website's response has headers that can't be set; such paths are now 404 as JSON.
  Checked: 13 Worker tests with credentials, 6 for sign-in, one for a revoked listener and 4 for the CLI, of which those for the session header, the listener and a member's agents fail with their protection taken out; 2 end to end in Chromium. The published dba CLI (0.2.0) signed calls to a local server through todospace and todospace mcp, and was refused once revoked. DBA's own registration code accepts the setup file for an https host.
  Not checked: the real devicebasedauth.org, which needs the site registered (^dba-register), and MCP sign-in through its consent page. Not yet: grants limited to resources, which give nothing until ^roles; gates and one-time grants (^step-up).
- [ ] Register the todospace audience with DBA ^dba-register who:curt needs:ops after:dba,q-domain
- [ ] Step-up for owner-only changes and for queues that need a human: pass DBA's challenge on, and check one-time and online grants ^step-up who:claude needs:ts after:dba,roles
  PLAN §7. Until then a grant with a gate the request does not satisfy, or with limits.uses, gives nothing.
- [ ] Roles kept by todospace, intersected with the DBA grant ^roles who:claude needs:ts after:dba,q-ecosystem
  And a member's queues with the grant's queue:<org>/<name> resources (PLAN §7).
- [ ] PayerDO per paying account with the tally meter; reserve from the OrgDO; budgets and per-member caps ^tally who:claude needs:ts after:report,q-payer,provider-registry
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
  PLAN §5.3. With the stored score, ask_for_work's probe of ready tasks by capability signature (PLAN §5.1), in place of reading every ready task.
- [ ] search_tasks over title, body and notes with FTS5, and list filters by due, tag and reporter, each with its index ^search who:claude needs:ts after:indexes
  PLAN §5.1 and §9. Also first-pass duplicate detection (PLAN §5.9). worker/test/org/query-plans.test.ts checks the new queries.
- [ ] Capabilities: granted, declared and demonstrated, with a vocabulary and aliases ^capabilities who:claude needs:ts after:ask
  PLAN §5.5.
- [ ] Rules for system-created tasks: decompose, review, investigate, root cause, repeat ^rules who:claude needs:ts,tests after:report,q-system-tasks
  PLAN §5.8. With runaway guards and dry-run reports.
- [ ] Detectors and alerts with dedup, ack and auto-resolve ^detectors who:claude needs:ts,tests after:scoring
  PLAN §5.9 and §5.10. With the MCP resource todospace://org/<org>/alerts (PLAN §8.3; an entry in MCP_RESOURCES).

## Phase 5. Managers

- [ ] Outstanding-work views and cumulative flow ^outstanding who:claude needs:ts after:indexes
  PLAN §4.1.
- [ ] Monte Carlo forecasts with seeded vectors and the critical chain ^forecast who:claude needs:ts,tests after:scoring
  PLAN §4.2.
- [ ] SubEtha alert topics with escalation and two-way acks ^alerts-subetha who:claude needs:ts after:detectors,provider-registry
- [ ] cronly jobs for system runs and the daily digest ^cronly who:claude needs:ts after:dba,provider-registry
- [ ] Assignment quality from history: affinity and exclusion rules ^assignment who:claude needs:ts after:capabilities

## Phase 6. Ecosystem and automation

- [ ] Tasklines import, export and two-way sync with TASKS.md files ^tasklines-bridge who:claude needs:ts after:report
  PLAN §8.9.
- [ ] GitHub Actions todospace-report and todospace-done using setup-dba ^gh-actions who:claude needs:ci after:dba
- [ ] AI-client plugin and worker skill ^plugin who:claude needs:ts,docs after:mcp
- [ ] Python SDK with the work loop ^sdk-py who:claude after:report
- [ ] HashBin evidence, audit snapshots and exports ^hashbin who:claude needs:ts after:dba,provider-registry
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
