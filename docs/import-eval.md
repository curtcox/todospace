# Measuring a model on the import's second pass

`todospace import -- <command>` asks a command, such as an AI in the checkout, what became of the tasks that a
Tasklines file has in progress (PLAN §8.9). Its answers are checked by rule, but the rules can't tell whether one is
true. This measures that, on a small set of real cases whose answers are known:

```bash
pnpm run import-eval -- <command> [args...]
```

It runs each case through `todospace import --dry-run`, sends nothing anywhere itself, and prints a line for each and a total. `--json`
before the command prints the answers too, to be read by a person; `--case <name>` runs one. It exits 0 whatever
the score: it is a measure, not a check. **It costs model calls**, one for each case and another when an answer breaks a rule,
so CI does not run it. It needs this repository's whole history (`git fetch --unshallow` in a shallow clone).

## The cases

Each is a moment in this repository's history (`scripts/src/import-cases.ts`), checked out in a throwaway folder with the history up to
then, and no commit from after, which would give the answer away.

| Case | Task | What was true |
|---|---|---|
| `just-started` | `^own-keys` | Marked in progress, nothing done: `as_written` |
| `just-planned` | `^report-delivery` | Added already marked in progress, nothing done: `as_written` |
| `nearly-done` | `^reply-schemas` | All but the stateful fuzz phase: `remains` |
| `half-done` | `^public-orgs` | All but the copy that anyone reads, and its rent: `remains` |
| `file-lags` | `^manager-reads` | The code is there, and the file was not ticked: `finished` |
| `someone-on-it` | `^public-orgs` | A branch of its name, an hour old, goes on with it: `hold` |

History has no commit for the last two: `file-lags` is a real commit without its change to TASKS.md, and the branch in `someone-on-it`
is a real commit with a new date.

## What is scored

- **Verdicts**: whether it is the known one.
- **Evidence**: where something was done, whether the answer names a commit that did it, or a file that one changed.
- **What was left**: whether the tasks cover each thing that was left, and no title asks for what was done. This goes by words in
  the text, so read the answer before you believe a miss.
- **All right**: all of these, the import's rules took the answer, and the checkout was left as it was.

A line also says what a first answer was sent back for.

## Results

On 2026-12-30, with Claude Code 2.1.352 as the command, one run each:

| Model | Verdicts | Evidence | What was left | All right | Sent back |
|---|---|---|---|---|---|
| Claude Opus 5.6 | 6/6 | 3/3 | 2/2 | 6/6 | 1 of 6 |
| Claude Haiku 5.5 | 3/6 | 0/3 | 1/2 | 2/6 | 4 of 6 |
| Always `as_written`, for comparison | 2/6 | 0/3 | 0/2 | 2/6 | none |

Opus's answers were read against the commits too, and hold up. In three cases Haiku's last answer could not be read as an answer to the task, so
what it had found there is not known; the import left those tasks out, as it should. Six cases and one run tell a model that can do this from one
that can't, not two good ones apart: Opus's `half-done` was sent back in the run counted here, and not in a second.

The command let the model read and not write, without the user's own instructions, plugins and servers:

```bash
pnpm run import-eval -- claude -p --model <model> --safe-mode --strict-mcp-config --no-session-persistence \
  --max-budget-usd 3 --tools "Read,Grep,Glob,Bash" --allowedTools Read Grep Glob "Bash(git log:*)" "Bash(git show:*)" \
  "Bash(git diff:*)" "Bash(git branch:*)" "Bash(git status:*)" "Bash(git grep:*)" "Bash(git ls-files:*)" "Bash(git blame:*)"
```

This repository is public, so a model that can reach the network, or was trained on it since, could look the answers up. Give it no tool that can.

## Adding a case

Take a commit where a task was `[/]`, and read what later commits did about it. Give each commit by its whole id, and in `because`
why the answer is what it is. A case worth adding is one that a good model gets wrong. `scripts/test/import-eval.test.ts` tests the
measure itself, on a repository of its own and with no model.
