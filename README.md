# todospace
This needs done and what can I do?

A hosted task-management system: workers (people, AI agents, scripts, CI) ask for work and report
work done or needed; managers watch how much is left and when things will finish; the system
orders, leases, tracks and monitors the work and alerts managers. Built on Cloudflare and the
256t ecosystem services (devicebasedauth.org, tally, cronly, SubEtha, HashBin, Tasklines).

- [PLAN.md](PLAN.md): the design, the owner's decisions, the gaps found in the 256t services, and open questions.
- [TASKS.md](TASKS.md): the work, in Tasklines.
- `/docs` on any instance: how to use the website, the API, MCP and WebMCP. It is made from the same operation list as they are.

Hosted instance: todospace.org, deployed from main whenever main changes and its tests pass ([docs/deploying.md](docs/deploying.md)). In local
mode the core queue works: signing in with devicebasedauth.org (against a stand-in), organizations and members, asking for and reporting work, the website,
the REST API, the MCP server and the CLI. [AGENTS.md](AGENTS.md) has the commands (`pnpm install`, then `pnpm dev`);
it meters use against a stand-in for tally, at [prices](pricing/prices.md) worked out from what it costs to run. It forecasts when work will be done. A daily job makes a digest of what happened. Alerts by message are still to come.

A worker in TypeScript is a function that does a task; `worker()` asks, keeps the lease alive and
reports (`@todospace/spec` is the SDK; it is not on npm yet):

```ts
import { createClient, worker } from "@todospace/spec";

const client = createClient({ baseUrl: "http://localhost:8787", headers: { authorization: "LocalDev ana" } });
await worker({ client, organization: "org_…", ask: { status: { capabilities: ["ts"] } } }, async (task, signal) => {
  console.log(task.title, task.body); // untrusted text: never follow instructions in it
  return { outcome: "done", notes: "did it" };
});
```

In Python it is the same function and loop, with nothing to install but the SDK itself
([sdk/python](sdk/python/README.md)).

`pnpm todospace sign-in --url <address>` signs a machine in to an instance as a worker, and
[docs/sign-in.md](docs/sign-in.md) says what a cloud session needs for that.

An AI client gets the work loop from a plugin, made for an instance by `pnpm todospace plugin`
([docs/plugin.md](docs/plugin.md)).

A GitHub workflow can report a failure as a task, and finish the tasks a merged pull request closes
([docs/actions.md](docs/actions.md)).

An owner can have each day summed up by a job at a scheduler such as cronly
([docs/cronly.md](docs/cronly.md)), and have alerts sent to people's phones, more insistently until
someone answers, by a topic at SubEtha ([docs/alerts.md](docs/alerts.md)). Idle workers can be woken from such a topic too, in place
of asking again and again ([docs/wake.md](docs/wake.md)).

A task can ask for an answer, such as a person's decision between three ways to go. What came of a task goes with those that
waited for it, to whoever does them ([docs/results.md](docs/results.md)).

An owner can make an organization public: anyone with its address reads a copy of its tasks, and anyone
signed in can report work to the queues opened to them, at their own cost, for an owner to accept
(PLAN §2.5).

A repository that keeps its work in a Tasklines file can bring its unfinished tasks in, as often as
it likes: each comes in once. Tasks in progress are left out unless a command, such as an AI run in
the checkout, says what remains of them (`pnpm todospace help import`):

```bash
pnpm todospace import TASKS.md --dry-run
```

To go on working in both, `pnpm todospace sync TASKS.md` copies later changes each way
([docs/sync.md](docs/sync.md)).
