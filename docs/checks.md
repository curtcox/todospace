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
written; they are in [`scripts/survey/`](../scripts/survey), for the adoption tasks to build on.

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
| Schemathesis against `wrangler dev` | none: only `whoami` existed, and the problems lived in machinery only test operations reach | a real bug: an unsupported method on a known path answers 404, not 405 | same | Release checklist once phase 1 adds writes (^report) |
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

Before each release (^release-checks): knip, Schemathesis against local mode, and a review of the
ratchet lists.

Dropped: jscpd, sonarjs, Spectral, type-coverage.

## Notes for the adoption tasks

- `no-unnecessary-condition` wrongly flags `JSON.stringify(v) ?? "null"` (worker/src/idempotency.ts):
  TypeScript types `JSON.stringify` as always returning a string, but it returns undefined for
  undefined. Keep the fallback with a comment.
- In flat-config ESLint, a later `no-restricted-syntax` entry replaces an earlier one for the same
  files, so generate one rule per file (every table except those it owns), as the prototype does.
- Match table names only after FROM, INTO, UPDATE, TABLE or JOIN: the bare name `idempotency` is
  also a module name.
- knip needs test files as entries and a fix for loading worker/vitest.config.ts (it resolves
  `./migrations` from the wrong directory).
- Redocly sends usage telemetry by default; turn it off in CI.
- Schemathesis is a Python tool: run it from a pinned virtualenv against `wrangler dev`, with a
  LocalDev credential (`-H "Authorization: LocalDev ana"`).
