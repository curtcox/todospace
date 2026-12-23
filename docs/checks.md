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
| `^scope-attrs`: "only the system holds system:run" in two files | cross-file literals; closed-set literals (all-literals mode) |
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
| Ratchet (^tools-ratchet) | scripts/src/ratchet.ts, scripts/ratchet.json | At first 15 type assertions, 10 non-null assertions, 7 suppressions, 1 accepted repeat, 1 accepted coincidence; on 2026-12-21, 9 type assertions and 8 suppressions, and non-null assertions reached zero and became a lint error (`no-non-null-assertion`) instead of a count. A rise or a fall fails until the file says so. |

Exceptions for the two literal checks are in `scripts/accepted.json`, each with its reason; an
entry no longer needed fails, as does a count that no longer matches.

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
  (.dependency-cruiser.cjs, eslint.config.mjs, scripts/eslint/rules.mjs, scripts/src/dead-refs.ts)
  since the latest release-* tag.
