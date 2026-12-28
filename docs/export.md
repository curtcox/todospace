# An organization's export

An owner can take a copy of everything an organization holds, at any time, without asking whoever
runs the instance (PRINCIPLES §3.1.1). It is one JSON document.

- **Website:** Settings, Export, saves it as a file.
- **CLI:** `todospace export garden.json --organization org_…` writes it to a file that only you can
  read, or prints it when no file is named. For a regular copy, run that on a schedule.
- **REST and MCP:** `export_organization` (`GET /v1/organizations/{organization}/export`) answers it
  a page at a time. Pass each page's `next` as `after` until it is null. Every page is the same
  document with some of the items: join each list across the pages in order, and take the rest from the
  last page that has it, but `at` from the first. `readExport` in `@todospace/spec` does that.

It needs the scope `export:read`, which only owners have. Each page is charged as one read, plus any
rows past what a read covers, and is still answered when nobody can pay: nobody's data is held back
for want of money.

**Keep it private.** It has members' names and ids, credential ids and every task's text. It has no
passwords, keys or invitation codes. The credentials todospace keeps that could be read back, the tokens for
SubEtha (docs/alerts.md, docs/wake.md) and the HashBin key (docs/results.md), are left out.

## What is in it

[spec/export.schema.json](../spec/export.schema.json) is its JSON Schema, which
`todospace export --schema` prints too. `format` is `todospace-export` and `version` is 1. Lists and
fields may be added to a version, so ignore those you do not know. A change that would mislead a
reader makes a new version.

| Field | What it has |
|---|---|
| `organization` | Its id, name, who made it and when, and who pays |
| `paused` | Since when, by whom and why, while it gives out no work |
| `alert_topic` | Where alerts are sent, without the token |
| `wake_topic` | Where idle workers are woken from, without the token |
| `content_store` | For how long published results are kept, and who set it, without the key |
| `queues`, `capabilities` | Those declared |
| `policies` | Every version of each kind. The highest is in force; a kind with none has the defaults |
| `tasks` | Every task, finished ones too |
| `edges` | What each task waits for: a task, or something in `externals`. `via` marks what a part waits for because the task it is a part of does |
| `externals` | What tasks wait for outside the organization, and when it happened |
| `notes`, `attempts` | What was said of each task, and each try at it: who, when, how it ended, its result, evidence |
| `leases`, `workers` | Who holds what now, and everyone who has asked for work |
| `alerts` | Every alert, resolved ones too |
| `digests` | What each day came to, for the last 90 days (docs/cronly.md) |
| `budgets`, `spending` | Limits, and what each member spent by month and kind, in micro-dollars |
| `events` | What happened to the work, by whom and with which credential, oldest first |
| `members`, `invitations` | Who belongs, with which roles and limits, and invitations still open |
| `member_changes` | What was done to the organization, its members and its invitations, oldest first |

It leaves out what is worked out from these (counts, scores, search indexes), answers kept for a day
for retries, messages about alerts on their way, and money on its way to or from the payer. `worker/test/org/export.test.ts` lists each
table and column left out, with why, and fails when one is neither exported nor listed.

## If the organization is in use

Pages are read one after another, so a large export is not of one moment. Something changed meanwhile
may be in one list as it was and in another as it is. The events come after the other lists of work, so
they tell of every change made while those were read. For a copy of one moment, first pause the
organization (`pause_organization`), and have nobody report work until it is done.

## As a Tasklines file

`todospace export garden.md --tasklines` writes the tasks as a
[Tasklines](https://github.com/curtcox/todo) file, to read or to open in Todo: a section for each
queue, parts under the task they are part of, and each task's `^id` its id here. `who:` is whoever
holds it now. What a line can't say (attempts with their evidence, notes, leases, value curves, how
sure an estimate is, references) is under the task as one line of JSON after `todospace:`. That line
also has the title or text if Tasklines can't give it back exactly. Members, settings, events and
money are only in the JSON document.

To work in a file and in todospace at once, use `todospace sync` instead ([sync.md](sync.md)).

A deleted organization can be exported until it is erased, 30 days after.

There is no import of this format yet.
