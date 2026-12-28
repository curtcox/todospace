# Releasing todospace

The owner runs this before each release. A release is a reviewed point, not a deployment: CI runs
`pnpm check` and more on every pull request and on main, and deploys each change to main that passes
([deploying.md](deploying.md)). This adds the slower checks, and a review of what the tools cannot judge: whether the
exceptions made since the last release still hold, and whether the architecture is still clean
(docs/checks.md says which tool covers what).

A release is a commit on main tagged `release-YYYY-MM-DD` (`release-YYYY-MM-DD.2` for a second one
that day). The review compares against the latest such tag.

## 1. Start clean

```bash
git switch main
git pull
git status            # nothing to commit
pnpm install --frozen-lockfile
```

## 2. Run the automated checks

```bash
pnpm run release:check
```

It stops at the first failure. In order:

| Step | What it checks | When it fails |
|---|---|---|
| `pnpm check` | What CI runs: boundaries, lint, repository checks, types, tests, TASKS.md | Fix it as you would in CI. |
| `pnpm run check:deps` | Known vulnerabilities in what is installed (`pnpm audit`) | Update the package, or override the one that brings it in (`pnpm.overrides`). Ignore an advisory in package.json only if it can't concern us, with the reason in docs/checks.md. |
| `pnpm run knip` | Unused files, dependencies and exports, with the test files as entries | Delete what is unused, or drop `export` from what only its own file uses. Something kept for a coming task comes back with that task: note it on the task, not in a knip ignore list. |
| `pnpm run probes` | That the checks still refuse what they are for: a small fault for each is planted in a throwaway copy, and must be named (about a minute) | A fault that goes unnamed is a check that has stopped covering something, even if it passes. Mend the check. If the fault no longer applies, change it in scripts/src/probes.ts. |
| `pnpm run e2e` | Playwright: the website in Chromium against a fresh local-mode `wrangler dev` (about 20 s; CI runs it too) | Each failure names the test and the step; Playwright's error context is in `e2e/test-results/`. Fix the website or the test; a changed message is a changed test. |
| `pnpm run fuzz` | Schemathesis against a fresh local-mode `wrangler dev`: requests generated from the published OpenAPI document, each operation alone and then chains of calls along its links, and every answer checked against it, replies included (about two minutes; needs Python 3.10+) | Each failure prints a `curl` to reproduce it and an `st replay` id (run it in `.cache/`). Fix the cause, in the contract or the code, with a test; never loosen a check or the schema to make it pass. |
| `pnpm run conformance` | The MCP project's conformance suite against `/mcp` on a fresh local-mode `wrangler dev`, for both protocol generations (about 20 s) | Each failure names its scenario and check. Fix the server; excuse a check in scripts/src/mcp-conformance.ts only for a feature the server does not offer or a fixture it does not have. |
| `pnpm run release:review` | Prints what changed since the last release in the reviewed exceptions: the ratchet's counts, accepted repeats and coincidences, suppression comments added, and the configuration that draws module boundaries; then what can be counted inside the Worker's modules | It only reports: steps 3 and 4 read it. |

`pnpm run load` is not part of it: it measures how many tasks a second one organization hands out on
this computer, with 100, 2,000 and 10,000 ready (under a minute). Run it before and after a change
to how work is chosen or stored, with nothing else running.

Options for Schemathesis go after `--`: `pnpm run fuzz -- --max-examples 500`.
`pnpm run release:review <ref>` reviews since another commit or tag.

## 3. Review the exceptions

Read the review's output. For each change:

- **Ratchet rises** (type assertions, suppressions): can the new one go? If it
  must stay, is it the single documented place for its reason (like the handler-erasure points),
  rather than one of several?
- **Accepted repeats and coincidences**: does each still mean two different things? If two of them
  are now one meaning, name it once and remove the entry.
- **Suppression comments**: does each give a reason, and is the reason still true?
- **Boundary configuration**: did a rule get wider (another table owner, another route file, an
  allowed import, a planned path) to let a change through? Would the change have been better made
  inside the module that owns it?

A count or entry that should come down: lower it now (the ratchet keeps gains).

## 4. Review the architecture

The tools catch the patterns they were built for. Read the changes since the last release
(`git log --stat release-…..HEAD`) and ask:

- Is each constant, closed set and rule declared once, in spec where clients share it, with code
  deriving from it, rather than written again where it is used?
- Is behaviour declared as data (the operation list, schemas such as `s.tagged`, policies, tables
  of handlers) rather than repeated in procedure, such as a check in a handler that the schema
  could state?
- Did a fix reach across a module barrier, even one the tools allow: SQL outside its owning
  module, Worker code into the organization's internals, a special case for one operation in
  shared machinery (`if (name === …)`)?
- Inside a module, and between those of one folder, where the boundaries do not look (the end of
  the review's output counts what it can):
  - Does a table have more writers than at the last release? Should one of them own what changes
    together, as worker/src/org/state.ts does?
  - Is a condition written in a second query, perhaps in other words, or once in SQL and once in
    TypeScript, with no test that the two agree?
  - Must a caller remember a second call after the first, or something bad follows? Then the first
    should make it.
  - Does one new case (a rule, a state, a kind of policy) need edits in several places, and does the
    compiler ask for each of them?
- Is anything built ahead of use that knip cannot see, such as an option nothing sets?

Write what you find as tasks in TASKS.md; fix before releasing what would be hard to undo once
released (anything in the published contract).

## 5. Try real MCP clients

Conformance is run by `release:check`; real clients also have habits. With `pnpm dev` running, in
Claude Code (and Claude Desktop, through `todospace mcp`):

```bash
claude mcp add --transport http todospace-local http://localhost:8787/mcp --header "Authorization: LocalDev me"
claude mcp list
```

- It says Connected; ask it which organizations you belong to, and to make one.
- Run the `work_loop` prompt in an organization with a task or two.
- `npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --header "Authorization: LocalDev me" --method tools/list` lists the tools.

Remove it afterwards with `claude mcp remove todospace-local`.

Then the plugin ([docs/plugin.md](plugin.md) has how to make and load it for local mode): ask it to take a task, and
check that it follows the skill, and that stopping while it holds one brings the reminder.

## 6. Check what is deployed

- The `deploy` job of the commit's CI run passed, and what [deploying.md](deploying.md) says to check by hand works there.

## 7. Tag

```bash
git tag -a release-YYYY-MM-DD -m "Release YYYY-MM-DD"
git push origin release-YYYY-MM-DD
```
