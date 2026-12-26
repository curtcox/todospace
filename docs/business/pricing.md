# How prices are worked out

Prices follow from what it costs to run todospace. The [cost model](../../pricing/costs.ts) says what
one unit of each thing sold uses, and what each use costs. `pnpm run prices` makes from it the
[price list](../../pricing/prices.md) and the one the code charges by. `GET /v1/prices` answers it.

## The rule

- A price is the least whole number of micro-dollars that leaves a third of what is kept: 92% of
  the price, after refunds and disputes. tally's share (0.21%) counts as a cost. That is what
  its sibling services keep until their reserves are full.
- `pnpm check` fails if the price list does not follow from the cost model, if any margin is under 15%, or
  if one is over 50% with no reason beside it.
- What the operator's Cloudflare plan includes is left out of the costs, so prices do not depend on how much of it others use.

## Nothing is sold below cost

Rows written to the database are most of the cost, and one call can write a few or thousands. Each price covers
a number of rows; a call that uses more is charged for them (`more_read`, `more_written`). The rows are
the database's own count, taken in the transaction that is charged.
[A test](../../worker/test/org/costs.test.ts) runs calls on small and large organizations and fails if one uses more than it pays for.

Calls that often write more than a call covers, so pay a unit or two of `more_written`: finishing a task,
changing its tags or needs, and the first ask after many tasks are reported, which puts them all in order.

| Cost | How it is paid for |
|---|---|
| A waiting call or stream looks in on the organization once a second, and asks again at the end | `waiting`, for each 25 seconds or part of them |
| Money set aside with tally | `funds`, at most every five minutes, while the organization is used |
| Data kept | `storage_month`, by the megabyte, worked out weekly; at least one megabyte |
| A public organization's page: the views | `public_org_month`, worked out weekly, and enough for some 30,000 views |
| Making that page again, after a change and at most every 15 minutes | as a read, with the rows it uses, and a `forecast`, when funds are next drawn |
| Looking for what is wrong, hourly | as a read, with the rows it uses, and a `forecast` while a deadline is to come, when funds are next drawn |

What nobody called for (the last five) is charged to the member `system`. It counts towards the organization's
budget, but a budget does not stop it.

## What is given away

- Refused calls, dry runs of changes, and retries with the same key.
- The member directory, pausing, and money itself, so that an owner without money can put things right.
- Calls on a lease, when there is no money: work given out may always be finished.
- Views of a public organization's page past what its rent covers.
- Storage while nobody pays. It cannot grow then, since whatever would add to it is refused.

The limits on calls a minute (`worker/wrangler.jsonc`) bound the first three, and by address, the views.

## What is not known yet

Rows are measured. How many views a public page has is a guess: none has had any. CPU time and how long the object works for a call are estimates, and no invoice has been
compared with the model. That the organization's object
is not billed between two looks is what Cloudflare's documentation says (read 2026-12-24), not something an invoice has shown.
