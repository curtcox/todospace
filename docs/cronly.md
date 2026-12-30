# A daily job at cronly

Each organization's system runs by itself: a lease that runs out is taken back when it does, and what is
wrong is looked for soon after each change, and hourly while there is work (PLAN §5.0). Once a day is
enough for the rest, and an owner can have a job at [cronly](https://cronly.org) see to it, by calling
`system_run` (`POST /v1/organizations/<org>/system/run`). It:

- checks every task's place among the others, and lists any count that is wrong. There should be none:
  one is a fault in todospace, so the Worker's log has it too, for whoever runs the instance;
- makes the **digest**: what was reported, done, cancelled and opened again, and which attempts failed,
  since the last one; what was done; what is open, and what holds up the most of it; what is wrong; and
  when the rest would be done.

Where an owner wants them, it also asks for an **audit snapshot** ([audit.md](audit.md)).

The website's Manage page shows the last seven, and `list_digests` answers them all. Each is kept for 90 days, as
it was made. They are not sent anywhere: only alerts are ([alerts.md](alerts.md)).

A call within 12 hours of the last digest makes no new one, and answers that. So a job that is tried again, or
runs too often, does no harm. A digest goes on from where the last ended, but covers a week at most.

It costs the organization's payer a write and, while there is work left, a forecast ([prices](../pricing/prices.md)), and more in an
organization with thousands of tasks. cronly charges for its run separately.

## The job

The job is the owner's own: in their cronly account, where they see its runs, pause it and pay for it.
todospace never calls cronly, and holds no key to it. The job signs in with a devicebasedauth.org credential that
the owner approves, for `todospace:system:run` on this organization and nothing else. Of the roles, only owners have that
action, so the job stops working if they are no longer one.

```bash
pnpm --silent todospace cronly --url https://tasks.example.com --organization org_… --cron "0 6 * * *" --timezone Europe/Paris
```

prints the three requests to send to cronly's API, in order: the action, which is the call; the job, which is
when; and the credential's access, which then waits for the owner's approval at devicebasedauth.org.

**cronly does not take the first and third yet.** It gives jobs credentials for a fixed list of services
(its `src/utils/job-templates.js` and `src/services/job-identity.js`, read on 2026-12-24), and no todospace instance
is on it. Until one can be ([asked for](https://github.com/curtcox/cronly/issues/5)), use another scheduler.

The access names a spending limit because cronly wants one. todospace does not hold a credential to it: to
limit what the job spends, set a budget (`set_budget`).

## Another scheduler

Anything that can run a command daily will do, on a device with a credential for `todospace:system:run`
on `org:<org_…>`, such as from cron or a scheduled GitHub workflow ([setup-dba](actions.md#set-up) signs that in):

```bash
pnpm --silent todospace system-run --url https://tasks.example.com --organization org_… --dba default
```

An owner can also press **Make a digest** on the Manage page, when there is none from the last 12 hours.

## What checks it

- `worker/test/org/digest.test.ts`: what a digest says, how often one is made and how long it is kept, and a count that is wrong.
- `worker/test/dba.test.ts`: a credential for `todospace:system:run` alone makes one, and reads nothing.
- `cli/test/cronly.test.ts`: the requests. `e2e/tests/manage.spec.ts`: the Manage page.

Not tried: a job at cronly, for the reason above; and signing in with a real credential, since no instance is deployed.
