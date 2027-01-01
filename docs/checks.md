# Checks: which tools catch which problems

The survey for TASKS.md ^tools-survey, 2026-12-21. The architecture review of that day found 13
problems, fixed in the "Architecture cleanup" tasks. This survey asks which tools would have caught
them in `pnpm check` instead of a review, and decides which to adopt.

## Method

Each candidate ran against two checkouts:

- **Baseline:** commit `37b183f`, the code before the cleanup (`1385af2` differs only in TASKS.md).
  A candidate "flags" a problem if its output there points at that problem's code.
- **Head:** after the cleanup (`39722e6`). What remains there is what adopting the tool costs now.

Off-the-shelf tools ran with their recommended settings. Where no tool existed, a prototype was
written (in `scripts/survey/` at commit `f71a918`, removed once the checks below replaced them).

## Results

The 13 problems, by their TASKS.md anchor, and what flagged each at the baseline:

| Problem | Flagged by |
|---|---|
| `^dryrun-coerce`: a dry run validated the body differently from the real call | none |
| `^wire`: path regex in four files, dry_run in five, advertised and accepted rules apart | cross-file literals |
| `^typed-input`: handler input untyped, so handlers would cast | strict lint, at the symptom (the runner's cast of input) |
| `^typed-ctx`: whoami re-checked the principal the runner guarantees | none |
| `^scope-attrs`: "only the system holds system:run" in two files (since then, owners may) | cross-file literals; closed-set literals (all-literals mode) |
| `^environments`: environment names in the Worker, written as strings in the renderer | closed-set literals; cross-file literals |
| `^env-vars`: provider variables typed by hand, reached through `as unknown as` | strict lint (`no-unsafe-type-assertion`) |
| `^provider-registry`: providers chosen procedurally | none |
| `^dev-tables`: dev routes and the recorder used the ledger's tables | table ownership |
| `^sql-closed-sets`: SQL CHECK lists repeated spec sets | none |
| `^worker-first`: run_worker_first repeated the routes | none |
| `^shared-text`: error schema and descriptions written twice | none |
| `^ui-fetch-rule`: lint rule exempted a file that does not exist | config paths |

Seven of thirteen were flagged by some candidate. The six that were not are design problems or
copies in another language (SQL, JSON config, paraphrased prose); the cleanup guarded each with a
test or a type instead (the sample-operation round trip, `HandlersFor`, the provider registry, the
SQL CHECK test, the run_worker_first test, `ERROR_BODY_SCHEMA`), and those stay in `pnpm test`.

Each candidate:

| Candidate | Problems flagged at baseline | Other findings at baseline | Findings at head | Decision |
|---|---|---|---|---|
| typescript-eslint `strictTypeChecked` + `no-unsafe-type-assertion`, `consistent-type-assertions`, `no-unnecessary-condition` | `^env-vars`, `^typed-input` (symptom) | 46, mostly style: `restrict-template-expressions` 12, `no-non-null-assertion` 9, `require-await` 3 | 49; 18 unsafe assertions | Adopt the assertion and condition rules, not the whole style set; ratchet the existing assertions |
| jscpd (copy-paste blocks; 50, 30 and 15 tokens) | none | 0, 1 and 7 duplicate blocks: import lines, two ledger queries | same | Drop: the problems were single-line repeats, never blocks |
| eslint-plugin-sonarjs (`recommended`, `no-duplicate-string` at 2) | none | 26: role-table scope names, repeated route paths and SQL, complexity | 27 | Drop: repeats are counted per file, and every problem here crossed files |
| Cross-file repeated literals (prototype) | `^wire`, `^scope-attrs`, `^environments` | about 18: error codes, JSON Schema and `typeof` type names, header names | 23 | Adopt with a checked-in list of accepted repeats: a new repeat fails |
| Closed-set literals (prototype, type-aware) | all literals: `^scope-attrs`, `^environments`; untyped only: `^environments` | all: 56, mostly error codes passed to ApiError (intended use); untyped: 11 | untyped: 9 (the client typing error codes as string, LocalDev's default kind, coincidences such as "worker") | Adopt the untyped mode, after the cross-file check, which covers most of it |
| Table ownership (generated `no-restricted-syntax`, SQL positions only) | `^dev-tables` | 2 tests reading a table directly | 0 | Adopt |
| Route ownership (`no-restricted-syntax` on `app.<method>`) | none (no stray route existed) | 0 | 0 | Adopt: a cheap guard against routes outside the operation list |
| Config paths (prototype) | `^ui-fetch-rule` | 3 global ignores of build output and planned folders | 0 once global ignores are skipped | Adopt, extended to dependency-cruiser and Wrangler paths |
| knip | none (it does not read lint config paths) | unused `@preact/signals`, providers not yet used by an operation, unused env helpers, test-only exports | similar | Release checklist, not CI: its findings are real but mostly "built ahead of use" until phase 1 |
| Spectral (`spectral:oas`) | could not run: it fails at start under Node 22 | | | Drop for Redocly |
| Redocly `lint` (recommended) | none | 2 warnings: licence identifier, no 4xx response listed | 2 | Adopt in CI: cheap proof the published OpenAPI is valid |
| Schemathesis against `wrangler dev` | none: only `whoami` existed, and the problems lived in machinery only test operations reach | a real bug: an unsupported method on a known path answers 404, not 405 (fixed: ^method-405) | same | Release checklist once phase 1 adds writes (^report) |
| type-coverage | not a detector | 98 to 99% on both | | Drop: it does not tell the two apart |
| Cast count (prototype, AST) | not a detector | 25 `as`, 9 `!` | 28 `as`, 10 `!` | Use as the ratchet's measure |

## Decisions

In `pnpm check` (so in CI):

1. typescript-eslint `no-unsafe-type-assertion`, `no-unnecessary-type-assertion` and
   `no-unnecessary-condition`, with today's assertions recorded so only new ones fail (^tools-ts-strict).
2. A cross-file repeated-literal check with a list of accepted repeats (^tools-dup).
3. Table and route ownership rules (^tools-ownership).
4. A config-path check over ESLint, dependency-cruiser and Wrangler configs (^tools-dead-refs).
5. Redocly lint of the generated OpenAPI document (^tools-contract).
6. The ratchet: assertion count and accepted repeats can fall, never rise (^tools-ratchet).
7. Later, the untyped closed-set literal rule (^tools-closed-set-lint).

Before each release (^release-checks, docs/release.md: `pnpm run release:check`): knip,
Schemathesis against local mode, and a review of the exceptions made since the last release.

Dropped: jscpd, sonarjs, Spectral, type-coverage.

## As adopted

Everything below runs in `pnpm run check:arch`, which CI runs.

| Check | Where | What adopting it found and changed |
|---|---|---|
| Assertion and condition rules (^tools-ts-strict) | eslint.config.mjs | 18 unsafe assertions: most replaced by type guards (`isRecord`, `isScope`, `isPrincipalKind`, `isProviderKind`, `assertInstance`); 7 remain, each disabled where it stands with its reason. Disable comments need a reason, and an unused one fails. |
| Ownership (^tools-ownership) | `todospace/table-owner`, `todospace/route-owner` in scripts/eslint/rules.mjs | Clean. Custom rules, not generated `no-restricted-syntax`, which a later config would replace. The table rule covers worker/test too. |
| Config paths (^tools-dead-refs) | scripts/src/dead-refs.ts | One dead reference: wrangler.jsonc's `$schema` named a root `node_modules/wrangler` pnpm never makes. Build output under .gitignore passes; install paths must exist; a folder named before it exists is listed with the task that creates it, until that task closes. |
| Files and code names in the instructions, and files in code comments (^stale-names) | scripts/src/dead-refs.ts | One: AGENTS.md told readers to use `isProduction`, deleted two tasks earlier. No comment named a missing file. TASKS.md, PLAN.md and this file are left out: they also tell the history. |
| Names every object answers to (^own-keys) | `no-restricted-syntax` in eslint.config.mjs | `in` with a name that is not a literal: 4, one of which let the CLI ignore `--constructor`. It cannot see the same mistake made by indexing (`schema.properties[name]`), which let input under `__proto__` past validation; `fieldOf` in spec/src/schema.ts is the one way to look up a field by a caller's name. |
| Repeated literals (^tools-dup) | scripts/src/dup.ts on scripts/src/literals.ts | 8 repeats; 7 named once (`apiJson` so worker answers are never cached, `noRoute`, `LOCALDEV_SCHEME`, `SERVICE_NAME`, `JSON_MEDIA_TYPE`), 1 accepted. Uses the TypeScript checker: a literal the compiler ties to a literal union is a use, not a copy. JSX attributes whose values are HTML's vocabulary (`class`, `type`, `role`, `aria-*` and a few more) are markup, not values; `value`, `placeholder` and the rest are still checked. |
| Closed-set literals (^tools-closed-set-lint) | scripts/src/closed-sets.ts | 8 findings; 7 typed (the client's fallback error codes, `LOCAL_DEFAULT_KIND`, `LOCAL_PROVIDER`), 1 coincidence accepted. A repository check rather than an ESLint rule: it shares the duplicate check's scanner, and finds the sets from spec's exported types, so none are listed by hand. |
| OpenAPI lint (^tools-contract) | scripts/src/contract.ts | 2 warnings, both fixed: the licence identifier, and 4XX/5XX responses generated from errors.json. Runs Redocly's library in process, so its CLI's telemetry never starts. |
| Schemathesis (^tools-fuzz) | `pnpm run fuzz` (scripts/src/fuzz.ts), before each release | Four findings, all fixed: a malformed Idempotency-Key was accepted on a dry run; report_done refused requests its schema allowed (which fields go with which outcome lived only in the handler: now `s.tagged`, one `oneOf` variant per outcome); an unknown task reference answered 422 though the schema can't know ids (now 404); and string lengths counted UTF-16 units, not characters, and patterns weren't Unicode-aware. Long polls need a request timeout above `wait_s`. |
| Query plans (^indexes) | worker/test/org/query-plans.test.ts | Runs every organization operation, with every filter, through a recording database and checks each query's `EXPLAIN QUERY PLAN`: no full table scan unless listed with why it reads every row, and no sort of all matches behind a `LIMIT`. Found the open-view counts reading every task and list_tasks by queue scanning; fixed with a filter and two indexes. Without statistics the planner preferred the new state index to the partial index of ready tasks, so ask_for_work names that index. |
| Reply schemas (^reply-schemas) | the runner (worker/src/run.ts), Schemathesis | Every reply is checked against its operation's published schema, in every environment, and Schemathesis checks them too, now with a stateful pass along the declared links. Nothing failed: the reply types were already checked at compile time. |
| Dependency advisories (^dependency-audit) | `pnpm run check:deps`, a CI job of its own and in `release:check` | Two high advisories and four moderate ones in domutils, which only a plugin of the build that is never switched on uses, and a low one in hono. All fixed. GHSA-6cpc-mj5c-m9rq is ignored in package.json: it is about the npm package `cli`, which pnpm takes our folder `cli/` for. It needs the network and can fail with no change here, so it is not part of `pnpm check`. |
| Quoted values and repeated rules in SQL (^tools-sql-sets) | scripts/src/sql-sets.ts | Any quoted closed-set value in a string or template outside the migrations, and two conditions without a parameter that go together in two places. One found on adoption: which tasks a rule may add about, now `ABOUT_THESE` in rules.ts. |
| Column ownership (^tools-column-owner) | `todospace/column-owner` in scripts/eslint/rules.mjs, `COLUMN_OWNERS` in eslint.config.mjs | Clean. It reads UPDATE, INSERT and ON CONFLICT, and fails where the columns are put together as it runs. Not in worker/test, where two tests put back old rows. |
| Limits (^tools-limits) | scripts/src/limits.ts | A number in a `maxLength` attribute; and one equal to a limit in spec/src/limits.ts, in a constant called LONGEST, MOST or MAX or in a schema outside spec. Two coincidences accepted, both in cli/src/review.ts. |
| Planted faults (^tools-probes) | `pnpm run probes` (scripts/src/probes.ts), before each release | A fault for each check of the architecture, 32 in all, in a throwaway copy: `pnpm check`'s own commands must name every one. It guards against a check that has stopped covering something, as the table rule had (^owned-tables). A new check gets a fault there. |
| Partial lists (^tools-complete-lists) | `partialLists` in scripts/src/closed-sets.ts | A top-level list or optional record in worker/src that leaves out some of a closed set, outside worker/src/org/sets.ts. Clean. A list inside a function or a larger record is not seen. |
| Prices (^prices) | scripts/src/prices.ts, worker/test/org/costs.test.ts | The price list follows from pricing/costs.ts, and each margin is at least 15%, and at most 50% unless it says why. The test counts the rows calls really use against those they pay for: a held call, a large organization's first ask and the hourly look for problems all cost more than was charged |
| Python SDK (^sdk-py) | scripts/src/python-sdk.ts, spec/vectors/wire.json, sdk/python/tests, e2e/tests/python.spec.ts | Its operations and types follow from the operation list; it and the TypeScript client make the same requests; its loop does what worker() does, against a stand-in and a real server; mypy and ruff, in CI only |
| Ratchet (^tools-ratchet) | scripts/src/ratchet.ts, scripts/ratchet.json | At first 15 type assertions, 10 non-null assertions, 7 suppressions, 1 accepted repeat, 1 accepted coincidence; on 2026-12-21, 9 type assertions and 8 suppressions, and non-null assertions reached zero and became a lint error (`no-non-null-assertion`) instead of a count. A rise or a fall fails until the file says so. |

Exceptions for the literal checks are in `scripts/accepted.json`, each with its reason; an
entry no longer needed fails, as does a count that no longer matches.

## The second survey: inside modules (2026-12-23)

An architecture review at `84692d0` found five problems `pnpm check` passed, all inside
worker/src/org or in what is not a string: rules kept as copies in SQL, limits copied as numbers, and
lists kept by hand. For TASKS.md ^tools-survey-2 each candidate ran against that commit, whatever had
been fixed since, and against head once `^task-state`, `^sql-sets`, `^one-limit`, `^owned-tables` and
`^rule-record` were done.

| Problem | Flagged by |
|---|---|
| `^task-state`: tasks' state, version and updated_at written in six files | column ownership; Semgrep and ast-grep rules, but for two of the nine updates and the insert, whose text has code in it |
| `^sql-sets`: sets of states and outcomes, and "ready", written in each query | quoted closed-set values; repeated rules ("ready", and what a rule may add about); Semgrep and ast-grep rules |
| `^one-limit`: the schemas' limits written again as numbers | written limits; a Semgrep or ast-grep rule for the attributes only |
| `^owned-tables`: ten tables missing from a hand-kept list | none; the owners are now worked out from the migrations, which stop the lint |
| `^rule-record`: TOWARDS and ABOUT, lists a new rule could be left out of | partial lists; the pattern `[…] as const satisfies readonly T[]` finds them too, but not lists typed otherwise |

| Candidate | At 84692d0 | At head | Time | Decision |
|---|---|---|---|---|
| Semgrep 1.190, four rules of ours | 7 column writes of 9, 36 quoted values (9 of them in migrations), 9 partial lists (4 in spec, 1 in the CLI), 8 attributes | the migrations and the named sets | 21 s | Drop: the rules are regular expressions, which our own checks run in a second, with the sets read from spec. A Python tool besides |
| ast-grep, the same rules | the same, 24 queries without the migrations | the named sets | under 1 s | Drop: fast, but it knows no types, so the sets would be listed by hand again |
| node-sql-parser over the queries in the sources | parsed 181 of 209: not `CROSS JOIN … ON` nor `ON CONFLICT`, among others, and it can't say what columns put together as it runs are | 172 of 202 | 3 s | Drop: a check that skips what it can't read is how `^owned-tables` happened |
| sqlfluff, sqlite dialect | none: layout, aliases and capitals, about 160 | the same | 3 s | Drop |
| dependency-cruiser within worker/src/org | none: it sees imports, not queries. Its metrics put db.ts, views.ts and policies.ts under the most modules, which is right | sets.ts and state.ts join them | 7 s | Keep as it is |
| ESLint no-magic-numbers | none: 136 others. It passes over attributes and constants, where every copy was | 132 | 7 s | Drop |
| jscpd at 50 and 25 tokens | none: 1 block, then 46 of signatures and markup | 1, then 49 | 2 s | Stay dropped |
| sonarjs `no-duplicate-string` at 2, `cognitive-complexity`, identical functions and branches | one update written twice in graph.ts; 34 and 16 in all | 32 and 16 | 7 s | Stay dropped |
| Closed-set values quoted in SQL (`check:repo sql-sets`) | 40, all copies | 0 | shares the scan | Adopt |
| Conditions repeated between queries (the same) | 13 pairs, most of them lookups by key; of those without a parameter, 2, both rules | 1, a real one that `^sql-sets` had missed | the same | Adopt, for pairs that take no parameter |
| Column ownership (`todospace/column-owner`) | all 9 updates and the insert | 0 | in the lint | Adopt; it fails on columns it can't read |
| Limits written as numbers (`check:repo limits`) | any number equal to one in a schema: 89, most by coincidence. Only those that say they are a limit: 18, of which 2 coincide | 2, both coincidences | shares the scan | Adopt the second |
| Lists of part of a closed set (`check:repo closed-sets`) | 6 in the Worker: TOWARDS, ABOUT, AFTER_FAILURES, SHOWS, FAILING, FINISHING, all since gone | 0 outside sets.ts | shares the scan | Adopt |

All adopted are exact and fast enough for `pnpm check`. Nothing flags these, so the release review
asks (docs/release.md step 4): a caller that must remember a second call; one new case that needs
edits in several places; a rule written in two queries in different words, or once in SQL and once
in TypeScript.

## The tests a second time, through cici (2026-12-30)

`.github/workflows/cici.yml` runs the same tests as ci.yml through [cici](https://github.com/curtcox/cici), at a pinned commit, on every push.
It records the result and time of each test (cici.json says how each suite runs), so that a flaky or slow one is named: 6 of the 11 failed runs
on main up to that day failed at the browser tests, and only their logs said which. The tests that a push could break run first, and then all the
others, so it also shows whether running only the first would have missed a failure. It is a trial. Nothing waits for it, it has no secrets, and
deleting those two files removes it. The results are public, on
[cici's report](https://github.com/curtcox/cici/blob/evidence/README.md). What it finds comes back as tasks tagged `cici` in the queue that gives out this
repository's work: a flaky or slow test, or a failure that reached main, which asks which check would have caught it sooner. Answer that in todospace, and cici records the answer. Whether it replaces the test steps of ci.yml is ^cici-decide in TASKS.md.

## Notes for the release checks

docs/release.md is the checklist; `pnpm run release:check` runs its automated steps.

- knip runs with its defaults, except that knip.json leaves out code copied into cli/vendor: its Vitest plugin takes the test files as entries, and
  worker/vitest.config.ts now resolves its paths from its own location, so knip can load it.
  Adopting it found 32 exports only their own file used (no longer exported), a dead helper
  (`isProduction`), and two unused dependencies (the root's `vitest`; `@preact/signals`, which
  comes back with ^ui-basic). It is clean now, so a new finding is a new change.
- Schemathesis runs by `pnpm run fuzz`: a hash-pinned virtualenv in `.cache/fuzz-venv`, rebuilt
  when scripts/fuzz/requirements.txt changes (regenerate it with pip-compile --generate-hashes
  from requirements.in), against `wrangler dev` (the worker package's migrate:local and serve
  scripts) with throwaway state and a LocalDev credential. It runs its passes side by side, each in an organization of its own: each operation
  alone (examples, coverage, fuzzing), then the stateful phase, chains of calls along the OpenAPI
  links operations declare (^reply-schemas), with scripts/fuzz/stateful.toml pinning
  ask_for_work's `wait_s` to 0: a chain of long polls took over ten minutes. Every reply is
  checked against its published schema in both.
- `pnpm run conformance` (scripts/src/mcp-conformance.ts, ^mcp) runs the Model Context Protocol
  project's suite, pinned, against local mode's `/mcp`, once per protocol generation (about 20 s).
  Many of its scenarios call tools that only a test server has; the script excuses those by the
  message that says so, and features not offered by name with a reason, and fails on the rest.
  It cannot show what a client that hangs up leaves behind: e2e/tests/mcp.spec.ts does.
- `pnpm run release:review` (scripts/src/review.ts) lists what changed in scripts/ratchet.json and
  scripts/accepted.json, the suppression comments added, and the boundary configuration
  (.dependency-cruiser.cjs, eslint.config.mjs, scripts/eslint, scripts/src/dead-refs.ts)
  since the latest release-* tag; then the modules that write each table, the functions most
  modules of worker/src/org call, and the files changed most often (^release-inside).
