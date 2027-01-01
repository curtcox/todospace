# Keeping a TASKS.md and todospace in step

`todospace sync` copies what changed in a [Tasklines](https://github.com/curtcox/todo) file to an
organization's tasks, and what changed there to the file. Run it in the checkout, by hand or on a
schedule, by someone who may read and report tasks there and edit them:

```sh
todospace sync TASKS.md --organization org_… --dry-run   # what it would do
todospace sync TASKS.md --organization org_…
```

Then commit the file together with `TASKS.md.sync.json`, the record of what the two last agreed on.
Without the record, a sync can't tell which side changed. It then matches the file's tasks to those
reported from it before, and treats whatever differs as changed on both sides. The record has titles,
fields and ids, but only a hash of each task's text.

## What goes over

| | From the file | From todospace |
|---|---|---|
| New tasks | Reported as [an import](../PLAN.md) would, with the same `--needs`, `--source` and command after `--` | Parts of the file's tasks, under them; and with `--queue` or `--tag`, the unfinished tasks there with it |
| Title, text, `due:`, `start:`, `every:`, `est:`, `!high`/`!low` | Yes | Yes |
| `needs:`, `#tags`, `after:` | Each one added or taken away | The same |
| Finished | `[x]` finishes the task, `[-]` cancels it | `[x]` with `done:` and what the worker said, or `[-]` |
| Opened again | Yes | Yes |
| In progress | No: `[/]` in the file is no lease | `[/]` while a worker has it |

- **A task with no `^id` is given one**, from its title, so that it can be renamed and moved.
- **Changed on both sides:** neither is taken. It is listed, and stays as it is until the two agree or
  `--prefer file` or `--prefer todospace` says whose word to take. A task finished on one side and only
  changed on the other is finished.
- **Gone from the file:** a finished task is forgotten. One still unfinished in todospace is listed, not
  cancelled.
- **A repeating task**, once done, is opened again in the file with its next date.
- **`who:` is never written or copied**, because in a repository it usually stands for what a task
  takes (the import reads it so). The queue isn't in the file either.
- **A task that asks something** needs its answer in the file too: what follows `Done:` in its notes, the
  words of one of its choices or others. Without that, `[x]` is not taken. Finished in todospace, its answer is
  the first of what the worker said.
- **What a side can't take** is listed with why: what a held task needs can't change, for one, and a
  value curve such as a window is more than `due:` says.

## Leaving tasks out

For a file with tasks that the organization's members are not to see, or that workers there are not to be given:

```sh
todospace sync TASKS.md --organization org_… --only shared --no-notes
```

- **`--only shared`** sends the tasks tagged `#shared`, and nothing of the others: not their titles, notes or
  `^id`s, nor in a dry run. A new task stays in the file until someone tags it, and its parts need the tag
  too. What came from todospace is there already, so it needs none.
- **A task that waits for one that stays, stays too**, and is named. Todospace would otherwise take it for ready. A
  task already there that is made to wait for one that stays is listed, to be settled.
- **A tag taken off later** takes nothing back: the task is listed, and nothing more goes either way until it is
  cancelled there or tagged again.
- **`--no-notes`** sends no task's notes, nor the answer in them, so one that asks something has to be finished there. Notes
  written there don't come into the file either, but what a worker says of a finished task does. Notes sent before are not
  taken back.

The record keeps both, and a later sync that would send more is refused: to send more on purpose, take `only` and `no_notes` out
of `TASKS.md.sync.json`. `todospace import` takes both flags too, but keeps no record, so it can't tell when they are forgotten.

The rest of the file is left exactly as it was. If the file is saved by something else while a sync is
running, it isn't overwritten: sync again.

The exit code is 0 when the two are in step, 1 when something is left to settle, and 2 for flags it
does not know.
